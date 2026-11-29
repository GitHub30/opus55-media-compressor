/**
 * Video / animated image → animated GIF that fits a byte limit.
 * One small probe pass yields the global palette and a size estimate; subsequent passes search the
 * largest width that fits (secant search on a power-law size model) with early abort on overflow.
 * Inter-frame optimisation: unchanged pixels become transparent and each frame is cropped to its
 * changed rectangle; identical frames are merged by extending the previous delay.
 */
import type { GifParams, ResultInfo } from './types';
import { buildPalette, Mapper, BAYER8, bayerAmplitude, samplePixels, samplesToPixels, type Palette } from './quantize';
import { GifWriter, type GifFrame } from './gif-writer';
import type { Report } from './image-engine';

export interface Frame { data: Uint8ClampedArray; width: number; height: number }

export interface FrameSource {
  readonly width: number;
  readonly height: number;
  readonly duration: number;
  /** native frame rate if known */
  readonly fps: number;
  frames(width: number, height: number, timestamps: number[]): AsyncGenerator<Frame | null>;
  dispose(): void;
}

export class CannotFit extends Error {
  code = 'cannot-fit';
  constructor(public detail: string) { super('cannot-fit'); }
}

const FPS_LADDER = [50, 30, 25, 24, 20, 15, 12, 10, 8, 6, 5];

interface EncodeOutcome {
  blob: Blob | null;
  bytes: number;
  /** true when the encode was aborted early because it already exceeded the limit */
  aborted: boolean;
  frames: number;
}

class FrameEncoder {
  private disp: Uint8Array;
  private ref: Uint8Array;
  private idx: Uint8Array;
  private first = true;
  private pending: GifFrame | null = null;
  private errCur: Float32Array;
  private errNxt: Float32Array;
  readonly writer: GifWriter;
  private readonly T: number;
  private readonly mapper: Mapper;
  private readonly thr2: number;
  private readonly amp: number;

  constructor(private w: number, private h: number, private pal: Palette, private p: GifParams) {
    const n = w * h;
    this.disp = new Uint8Array(n * 3);
    this.ref = new Uint8Array(n * 3);
    this.idx = new Uint8Array(n);
    this.errCur = new Float32Array((w + 2) * 3);
    this.errNxt = new Float32Array((w + 2) * 3);
    this.T = pal.count - 1; // last entry is the transparent slot
    this.mapper = new Mapper({ ...pal, count: pal.count - 1, transparentIndex: -1 }, false);
    this.writer = new GifWriter(w, h, pal.rgba, pal.count, p.loop);
    const t = Math.max(0, p.threshold);
    this.thr2 = t * t * 9;
    this.amp = bayerAmplitude(pal.count) * 0.75;
  }

  /** delay in centiseconds */
  add(data: Uint8ClampedArray, delay: number) {
    const { w, h, disp, ref, idx, T, mapper, pal } = this;
    const P = pal.rgba;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    const dither = this.p.dither;
    let cur = this.errCur, nxt = this.errNxt;
    for (let y = 0; y < h; y++) {
      const ltr = dither !== 'floyd' || (y & 1) === 0;
      for (let s = 0; s < w; s++) {
        const x = ltr ? s : w - 1 - s;
        const p = y * w + x, i = p * 4, j = p * 3;
        const r0 = data[i], g0 = data[i + 1], b0 = data[i + 2];
        if (!this.first) {
          const dr = r0 - ref[j], dg = g0 - ref[j + 1], db = b0 - ref[j + 2];
          if (2 * dr * dr + 4 * dg * dg + 3 * db * db <= this.thr2) { idx[p] = T; continue; }
        }
        let q: number;
        if (dither === 'floyd') {
          const e = (x + 1) * 3;
          let r = r0 + cur[e], g = g0 + cur[e + 1], b = b0 + cur[e + 2];
          r = r < 0 ? 0 : r > 255 ? 255 : r | 0; g = g < 0 ? 0 : g > 255 ? 255 : g | 0; b = b < 0 ? 0 : b > 255 ? 255 : b | 0;
          q = mapper.nearest(r, g, b);
          const k = 0.8;
          const er = (r - P[q * 4]) * k, eg = (g - P[q * 4 + 1]) * k, eb = (b - P[q * 4 + 2]) * k;
          const dx = ltr ? 3 : -3;
          cur[e + dx] += er * 0.4375; cur[e + dx + 1] += eg * 0.4375; cur[e + dx + 2] += eb * 0.4375;
          nxt[e - dx] += er * 0.1875; nxt[e - dx + 1] += eg * 0.1875; nxt[e - dx + 2] += eb * 0.1875;
          nxt[e] += er * 0.3125; nxt[e + 1] += eg * 0.3125; nxt[e + 2] += eb * 0.3125;
          nxt[e + dx] += er * 0.0625; nxt[e + dx + 1] += eg * 0.0625; nxt[e + dx + 2] += eb * 0.0625;
        } else if (dither === 'bayer') {
          const o = BAYER8[((y & 7) << 3) | (x & 7)] * this.amp;
          const r = r0 + o, g = g0 + o, b = b0 + o;
          q = mapper.nearest(r < 0 ? 0 : r > 255 ? 255 : r | 0, g < 0 ? 0 : g > 255 ? 255 : g | 0, b < 0 ? 0 : b > 255 ? 255 : b | 0);
        } else {
          q = mapper.nearest(r0, g0, b0);
        }
        // A changed source pixel that maps to the colour already on screen needs no update.
        if (!this.first && P[q * 4] === disp[j] && P[q * 4 + 1] === disp[j + 1] && P[q * 4 + 2] === disp[j + 2]) {
          idx[p] = T;
          ref[j] = r0; ref[j + 1] = g0; ref[j + 2] = b0;
          continue;
        }
        idx[p] = q;
        disp[j] = P[q * 4]; disp[j + 1] = P[q * 4 + 1]; disp[j + 2] = P[q * 4 + 2];
        ref[j] = r0; ref[j + 1] = g0; ref[j + 2] = b0;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      if (dither === 'floyd') { const t = cur; cur = nxt; nxt = t; nxt.fill(0); }
    }
    this.errCur = cur; this.errNxt = nxt;
    if (this.first) { minX = 0; minY = 0; maxX = w - 1; maxY = h - 1; }
    this.first = false;
    if (maxX < 0) {
      // nothing changed: extend the previous frame
      if (this.pending) this.pending.delay += delay;
      return;
    }
    const bw = maxX - minX + 1, bh = maxY - minY + 1;
    let sub: Uint8Array;
    if (bw === w && bh === h) sub = idx.slice();
    else {
      sub = new Uint8Array(bw * bh);
      for (let y = 0; y < bh; y++) sub.set(idx.subarray((minY + y) * w + minX, (minY + y) * w + minX + bw), y * bw);
    }
    this.flushPending();
    this.pending = { indices: sub, x: minX, y: minY, width: bw, height: bh, delay, transparentIndex: T, disposal: 1 };
  }

  private flushPending() {
    if (this.pending) { this.writer.addFrame(this.pending); this.pending = null; }
  }

  get bytes() { return this.writer.length + (this.pending ? this.pending.indices.length * 0.6 : 0); }

  finish(): Blob {
    this.flushPending();
    return this.writer.finish();
  }
}

function timestampsFor(start: number, end: number, fps: number, speed: number): number[] {
  const step = speed / fps;
  const ts: number[] = [];
  for (let t = start; t < end - 1e-6 && ts.length < 20000; t += step) ts.push(t);
  if (!ts.length) ts.push(start);
  return ts;
}

function delaysFor(n: number, fps: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Math.round(((i + 1) * 100) / fps) - Math.round((i * 100) / fps));
  return out;
}

export async function makeGif(
  src: FrameSource, p: GifParams, report: Report, signal: { canceled: boolean },
): Promise<{ blob: Blob; info: ResultInfo }> {
  const dur = src.duration;
  const start = Math.min(Math.max(0, p.start || 0), Math.max(0, dur - 0.01));
  const end = p.end > 0 ? Math.min(p.end, dur) : dur;
  if (!(end > start)) throw new CannotFit('range');
  const aspect = src.height / src.width;
  const speed = p.speed > 0 ? p.speed : 1;
  const srcW = src.width;
  const fixedWidth = p.width > 0;
  const maxW = Math.max(16, Math.round(fixedWidth ? Math.min(p.width, 4096) : Math.min(srcW, p.maxWidth || 1280)));
  const colors = Math.min(256, Math.max(2, p.colors || 256));
  const notes: ResultInfo['notes'] = [];
  let attempts = 0;
  const max = p.maxBytes;
  const dimsFor = (w: number): [number, number] => [Math.max(1, Math.round(w)), Math.max(1, Math.round(w * aspect))];

  let fps = Math.min(50, Math.max(1, p.fps || 10));
  const startFps = fps;
  const ladder = [fps, ...FPS_LADDER.filter((f) => f < fps)];
  let palette: Palette | null = null;
  const check = () => { if (signal.canceled) throw new Error('canceled'); };
  let progressBase = 0;

  const encode = async (w: number, ts: number[], probeFrames: Frame[] | null, abortAt: number): Promise<EncodeOutcome> => {
    const [W, H] = dimsFor(w);
    const delays = delaysFor(ts.length, fps);
    const enc = new FrameEncoder(W, H, palette!, p);
    attempts++;
    let lastData: Uint8ClampedArray | null = null;
    const iter = probeFrames ? null : src.frames(W, H, ts);
    for (let k = 0; k < ts.length; k++) {
      check();
      let f: Frame | null;
      if (probeFrames) f = probeFrames[k] ?? null;
      else { const r = await iter!.next(); f = r.done ? null : r.value; }
      if (f && (f.width !== W || f.height !== H)) f = null;
      if (f) lastData = f.data;
      // missing frames repeat the previous one (merged into its delay by the encoder)
      if (lastData) enc.add(lastData, delays[k]);
      if (k % 4 === 0) report(Math.min(0.97, progressBase + (k / ts.length) * 0.22), 'gif', attempts, `${W}×${H} @${fps}fps`);
      if (abortAt > 0 && enc.bytes > abortAt) {
        await iter?.return(undefined);
        const est = enc.bytes * (ts.length / Math.max(1, k + 1));
        return { blob: null, bytes: est, aborted: true, frames: k + 1 };
      }
    }
    const blob = enc.finish();
    return { blob, bytes: blob.size, aborted: false, frames: ts.length };
  };

  let nextFpsCap = Infinity;
  for (const f of ladder) {
    if (f > nextFpsCap) continue;
    fps = f;
    const ts = timestampsFor(start, end, fps, speed);
    // ---- probe pass (palette + size model) ----
    const probeBudget = 96e6;
    let probeW = Math.min(maxW, 320);
    const perFrame = (w: number) => dimsFor(w)[0] * dimsFor(w)[1] * 4;
    while (probeW > 64 && perFrame(probeW) * ts.length > probeBudget) probeW = Math.round(probeW * 0.8);
    const [PW, PH] = dimsFor(probeW);
    const probeFrames: Frame[] = [];
    const samples: number[] = [];
    const perFrameSamples = Math.max(256, Math.floor(400000 / ts.length));
    report(progressBase, 'probe', attempts, `${PW}×${PH}`);
    let k = 0;
    for await (const fr of src.frames(PW, PH, ts)) {
      check();
      if (fr) { probeFrames.push(fr); samplePixels(fr.data, perFrameSamples, samples); }
      else probeFrames.push(probeFrames[probeFrames.length - 1]);
      if (++k % 8 === 0) report(Math.min(0.2, (k / ts.length) * 0.2), 'probe', attempts, `${k}/${ts.length}`);
    }
    if (!probeFrames.length || !probeFrames[0]) throw new Error('no-frames');
    if (!palette) {
      const pal = buildPalette(samplesToPixels(samples), colors, false, 1);
      // append transparent slot
      const rgba = new Uint8Array((pal.count + 1) * 4);
      rgba.set(pal.rgba.subarray(0, pal.count * 4));
      palette = { rgba, count: pal.count + 1, transparentIndex: pal.count, exact: pal.exact };
    }
    progressBase = 0.2;
    if (fixedWidth && probeW !== maxW) {
      probeFrames.length = 0;
      const r = await encode(maxW, ts, null, 0);
      if (r.bytes > max) notes.push(['note.overLimit']);
      return finish(r, maxW);
    }
    const probe = await encode(probeW, ts, probeFrames, 0);
    probeFrames.length = 0;
    if (fixedWidth) {
      if (probe.bytes > max) notes.push(['note.overLimit']);
      return finish(probe, maxW);
    }

    // ---- search ----
    const target = max * 0.99;
    const minW = Math.min(maxW, fps === ladder[ladder.length - 1] || !p.autoFps ? 64 : 200);
    type M = { w: number; bytes: number; exact: boolean };
    const meas: M[] = [{ w: probeW, bytes: probe.bytes, exact: true }];
    let lo: { w: number; out: EncodeOutcome } | null = probe.bytes <= max ? { w: probeW, out: probe } : null;
    let hiW = probe.bytes > max ? probeW : Infinity;
    if (probeW === maxW && lo) return finish(lo.out, maxW);

    const predict = (): number => {
      const sorted = [...meas].sort((a, b) => a.w - b.w);
      let e = 1.7;
      let ref = sorted[sorted.length - 1];
      if (sorted.length >= 2) {
        // pick the two measurements closest to the target size
        const byDist = [...meas].sort((a, b) => Math.abs(Math.log(a.bytes / target)) - Math.abs(Math.log(b.bytes / target)));
        const [m1, m2] = byDist;
        if (m1.w !== m2.w) e = Math.log(m1.bytes / m2.bytes) / Math.log(m1.w / m2.w);
        if (!isFinite(e)) e = 1.7;
        e = Math.min(2.4, Math.max(1.1, e));
        ref = m1;
      }
      return ref.w * Math.pow(target / ref.bytes, 1 / e);
    };

    for (let a = 0; a < 7; a++) {
      let w = Math.round(predict());
      const loW = lo ? lo.w : 0;
      w = Math.min(w, maxW, hiW - 1);
      if (w <= loW) w = loW + Math.max(1, Math.round((Math.min(maxW, hiW) - loW) / 2));
      w = Math.max(w, Math.min(minW, hiW - 1));
      if (w >= hiW || (lo && w <= lo.w) || w < 16) break;
      if (lo && (Math.min(hiW, maxW + 1) - lo.w) <= Math.max(3, lo.w * 0.015)) break;
      progressBase = 0.25 + a * 0.1;
      const out = await encode(w, ts, null, max * 1.02);
      meas.push({ w, bytes: out.bytes, exact: !out.aborted });
      if (!out.aborted && out.bytes <= max) {
        if (!lo || w > lo.w) lo = { w, out };
        if (w >= maxW || out.bytes >= max * 0.95) break;
      } else {
        hiW = Math.min(hiW, w);
        if (w <= minW) break;
      }
    }
    if (lo) {
      if (fps !== startFps) notes.push(['note.fpsReduced', { fps }]);
      return finish(lo.out, lo.w);
    }
    if (!p.autoFps) break;
    // Estimate the size at the minimum width and jump straight to a frame rate that should fit.
    const smallest = [...meas].sort((a, b) => a.w - b.w)[0];
    const atMin = smallest.bytes * Math.pow(Math.min(minW, smallest.w) / smallest.w, 1.7);
    nextFpsCap = fps * Math.min(0.95, (max / Math.max(1, atMin)) * 1.1);
  }
  throw new CannotFit('gif');

  function finish(out: EncodeOutcome, w: number): { blob: Blob; info: ResultInfo } {
    const [W, H] = dimsFor(w);
    if (W < srcW && !fixedWidth) notes.push(['note.resized', { w: W, h: H }]);
    report(1, 'done', attempts);
    return { blob: out.blob!, info: { width: W, height: H, notes, attempts, fps, colors: palette!.count - 1 } };
  }
}
