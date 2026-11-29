/** Frame sources for the GIF engine (worker side). */
import { Input, ALL_FORMATS, BlobSource, CanvasSink, type InputVideoTrack } from 'mediabunny';
import type { Frame, FrameSource } from './gif-engine';
import { EngineError } from './video-engine';

function readCanvas(c: OffscreenCanvas | HTMLCanvasElement, w: number, h: number): Frame {
  const ctx = (c as OffscreenCanvas).getContext('2d') as OffscreenCanvasRenderingContext2D;
  const img = ctx.getImageData(0, 0, w, h);
  return { data: img.data, width: w, height: h };
}

/** WebCodecs decoding through Mediabunny (fast, hardware accelerated). */
export async function mediabunnySource(file: Blob): Promise<FrameSource> {
  if (typeof VideoDecoder === 'undefined') throw new EngineError('no-webcodecs');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  let track: InputVideoTrack | null;
  try { track = await input.getPrimaryVideoTrack(); } catch { input.dispose(); throw new EngineError('unsupported-container'); }
  if (!track) { input.dispose(); throw new EngineError('no-video'); }
  if (!(await track.canDecode())) { input.dispose(); throw new EngineError('unsupported-decode'); }
  const t = track;
  // Timestamps may not start at 0 (e.g. MPEG-TS, edited MP4): work in a 0-based timeline.
  const first = Math.max(0, await input.getFirstTimestamp().catch(() => 0));
  const duration = (await input.computeDuration()) - first;
  let fps = 30;
  try { const s = await t.computePacketStats(240); if (isFinite(s.averagePacketRate)) fps = s.averagePacketRate; } catch { /* */ }
  return {
    width: t.displayWidth,
    height: t.displayHeight,
    duration,
    fps,
    async *frames(w, h, timestamps) {
      const sink = new CanvasSink(t, { width: w, height: h, fit: 'fill', poolSize: 2 });
      try {
        for await (const wc of sink.canvasesAtTimestamps(timestamps.map((x) => x + first))) {
          yield wc ? readCanvas(wc.canvas, w, h) : null;
        }
      } catch (e) {
        throw new EngineError('unsupported-decode', e instanceof Error ? e.message : String(e));
      }
    },
    dispose() { input.dispose(); },
  };
}

/** Animated GIF / WebP / APNG / AVIF input via the ImageDecoder API (already composited frames). */
export async function imageDecoderSource(file: Blob): Promise<FrameSource> {
  if (typeof ImageDecoder === 'undefined') throw new EngineError('no-webcodecs');
  const type = file.type || 'image/gif';
  if (!(await ImageDecoder.isTypeSupported(type))) throw new EngineError('unsupported-decode');
  const data = await file.arrayBuffer();
  const dec = new ImageDecoder({ data, type });
  await dec.tracks.ready;
  await dec.completed;
  const track = dec.tracks.selectedTrack!;
  const count = track.frameCount;
  // timeline from frame durations
  const starts: number[] = [];
  let t = 0, w = 0, h = 0;
  for (let i = 0; i < count; i++) {
    const { image } = await dec.decode({ frameIndex: i });
    if (i === 0) { w = image.displayWidth; h = image.displayHeight; }
    starts.push(t);
    const d = (image.duration ?? 100000) / 1e6;
    t += d > 0.011 ? d : 0.1; // browsers treat tiny delays as 100 ms
    image.close();
  }
  const duration = Math.max(t, 0.01);
  return {
    width: w, height: h, duration, fps: count / duration, frameTimes: starts,
    async *frames(ow, oh, timestamps) {
      const canvas = new OffscreenCanvas(ow, oh);
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.imageSmoothingQuality = 'high';
      let fi = 0;
      for (const ts of timestamps) {
        while (fi + 1 < count && starts[fi + 1] <= ts + 1e-6) fi++;
        const { image } = await dec.decode({ frameIndex: fi });
        ctx.clearRect(0, 0, ow, oh);
        ctx.drawImage(image, 0, 0, ow, oh);
        image.close();
        const img = ctx.getImageData(0, 0, ow, oh);
        yield { data: img.data, width: ow, height: oh };
      }
    },
    dispose() { dec.close(); },
  };
}

/** Frames supplied by the main thread (HTMLVideoElement seeking or ffmpeg.wasm raw output). */
export function externalSource(
  id: string, info: { width: number; height: number; duration: number; fps: number },
  post: (msg: unknown) => void,
  inbox: { wait(seq: number): Promise<{ width: number; height: number; data: ArrayBuffer | null }> },
): FrameSource {
  let seq = 0;
  return {
    ...info,
    async *frames(w, h, timestamps) {
      const s = ++seq;
      post({ type: 'need-frames', id, seq: s, width: w, height: h, timestamps });
      for (let i = 0; i < timestamps.length; i++) {
        const f = await inbox.wait(s);
        post({ type: 'frame-ack', id, seq: s });
        if (f.data === null && f.width === -1) throw new EngineError('unsupported-decode', 'external');
        yield f.data ? { data: new Uint8ClampedArray(f.data), width: f.width, height: f.height } : null;
      }
    },
    dispose() { /* nothing */ },
  };
}
