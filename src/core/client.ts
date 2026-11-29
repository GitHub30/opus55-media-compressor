/** Main-thread orchestration: worker lifecycle, engine fallbacks, external frame pumping. */
import type {
  GifParams, ImageParams, MediaInfo, ResultInfo, VideoParams, WorkerRequest, WorkerResponse, FrameSourceKind,
} from './types';
import { FALLBACK_CODES } from './types';
import MediaWorker from './media.worker.ts?worker';

export interface TaskResult { blob: Blob; mime: string; ext: string; info: ResultInfo }
export interface ProgressEvt { progress: number; stage: string; attempt?: number; detail?: string }
export type OnProgress = (p: ProgressEvt) => void;

export class TaskError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

let seq = 0;
const nextId = () => `t${++seq}`;

class WorkerHandle {
  readonly w: Worker;
  private handlers = new Map<string, (m: WorkerResponse) => void>();
  private dead = false;
  constructor() {
    this.w = new MediaWorker();
    this.w.onmessage = (e: MessageEvent<WorkerResponse>) => this.handlers.get(e.data.id)?.(e.data);
    // A worker that fails to load (e.g. stale hashed file after an update) or crashes must not stall the queue.
    this.w.onerror = (e) => { e.preventDefault?.(); this.fail('worker-error', e.message || 'worker failed to load'); };
    this.w.onmessageerror = () => this.fail('failed', 'message error');
  }
  private fail(code: string, message: string) {
    for (const [id, fn] of [...this.handlers]) fn({ type: 'error', id, code, message });
    this.handlers.clear();
  }
  on(id: string, fn: (m: WorkerResponse) => void) {
    if (this.dead) { fn({ type: 'error', id, code: 'canceled', message: 'terminated' }); return; }
    this.handlers.set(id, fn);
  }
  off(id: string) { this.handlers.delete(id); }
  send(m: WorkerRequest | { type: 'cancel' }, transfer: Transferable[] = []) { if (!this.dead) this.w.postMessage(m, transfer); }
  terminate() {
    if (this.dead) return;
    this.dead = true;
    this.w.terminate();
    this.fail('canceled', 'terminated');
  }
}

let probeWorker: WorkerHandle | null = null;

function workerCall(
  handle: WorkerHandle, req: WorkerRequest, onProgress: OnProgress | undefined, transfer: Transferable[] = [],
  onNeedFrames?: (m: Extract<WorkerResponse, { type: 'need-frames' }>) => void,
  onAck?: (m: Extract<WorkerResponse, { type: 'frame-ack' }>) => void,
): Promise<WorkerResponse> {
  return new Promise((resolve, reject) => {
    handle.on(req.id, (m) => {
      if (m.type === 'progress') onProgress?.(m);
      else if (m.type === 'need-frames') onNeedFrames?.(m);
      else if (m.type === 'frame-ack') onAck?.(m);
      else { handle.off(req.id); m.type === 'error' ? reject(new TaskError(m.code, m.message)) : resolve(m); }
    });
    handle.send(req, transfer);
  });
}

// ---------------- probing ----------------

export function guessKind(file: File): 'image' | 'video' | 'unknown' {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (/\.(mov|mp4|m4v|webm|mkv|avi|wmv|flv|3gp|3g2|ts|mts|m2ts|ogv|mpg|mpeg)$/i.test(file.name)) return 'video';
  if (/\.(png|jpe?g|gif|webp|avif|bmp|tiff?|heic|heif|svg|ico|jxl)$/i.test(file.name)) return 'image';
  return 'unknown';
}

export function imageFormatOf(file: File): string | null {
  const t = file.type.toLowerCase();
  const m: Record<string, string> = {
    'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/png': 'png', 'image/apng': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
    'image/avif': 'avif', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'image/heic': 'heic', 'image/heif': 'heic', 'image/svg+xml': 'svg',
  };
  if (m[t]) return m[t];
  const ext = file.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  const e: Record<string, string> = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', avif: 'avif', bmp: 'bmp', tif: 'tiff', tiff: 'tiff', heic: 'heic', heif: 'heic', svg: 'svg' };
  return ext ? e[ext] ?? null : null;
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}

async function probeVideoElement(file: Blob): Promise<MediaInfo | null> {
  const v = document.createElement('video');
  v.muted = true; v.preload = 'metadata'; v.playsInline = true;
  const url = URL.createObjectURL(file);
  try {
    const ok = await withTimeout(new Promise<boolean>((res) => {
      v.onloadedmetadata = () => res(v.videoWidth > 0);
      v.onerror = () => res(false);
      v.src = url;
    }), 15000, false);
    if (!ok) return null;
    return { kind: 'video', width: v.videoWidth, height: v.videoHeight, duration: isFinite(v.duration) ? v.duration : 0, fps: 30, canDecode: true };
  } finally {
    v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url);
  }
}

async function decodeOnMain(file: Blob): Promise<ImageBitmap | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || 1024, h = img.naturalHeight || 1024; // SVG without intrinsic size
    return await createImageBitmap(img, { resizeWidth: w, resizeHeight: h });
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

export async function probe(file: File): Promise<MediaInfo | null> {
  probeWorker ??= new WorkerHandle();
  const id = nextId();
  let info: MediaInfo | null = null;
  try {
    const r = await withTimeout(workerCall(probeWorker, { type: 'probe', id, file }, undefined), 30000, null);
    if (r && r.type === 'probe') info = r.info;
  } catch { /* ignore */ }
  const kind = guessKind(file);
  if (!info && kind !== 'image') info = await probeVideoElement(file);
  if (!info && kind !== 'video') {
    const bmp = await decodeOnMain(file);
    if (bmp) { info = { kind: 'image', width: bmp.width, height: bmp.height }; bmp.close(); }
  }
  return info;
}

// ---------------- external frame providers ----------------

class VideoElementFrames {
  private v: HTMLVideoElement;
  private url: string;
  private canvas = document.createElement('canvas');
  private constructor(file: Blob) {
    this.v = document.createElement('video');
    this.v.muted = true; this.v.playsInline = true; this.v.preload = 'auto';
    this.url = URL.createObjectURL(file);
  }
  static async open(file: Blob): Promise<VideoElementFrames | null> {
    const p = new VideoElementFrames(file);
    const ok = await withTimeout(new Promise<boolean>((res) => {
      p.v.onloadeddata = () => res(p.v.videoWidth > 0);
      p.v.onerror = () => res(false);
      p.v.src = p.url;
    }), 20000, false);
    if (!ok) { p.close(); return null; }
    return p;
  }
  private seek(t: number): Promise<void> {
    const v = this.v;
    if (Math.abs(v.currentTime - t) < 1e-4 && v.readyState >= 2) return Promise.resolve();
    return withTimeout(new Promise<void>((res) => {
      v.onseeked = () => res();
      v.currentTime = t;
    }), 8000, undefined);
  }
  async frame(t: number, w: number, h: number): Promise<ArrayBuffer> {
    await this.seek(Math.min(t, Math.max(0, this.v.duration - 0.001)));
    const c = this.canvas;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.v, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data.buffer;
  }
  close() { this.v.removeAttribute('src'); this.v.load(); URL.revokeObjectURL(this.url); }
}

type ExternalKind = 'video-element' | 'ffmpeg';

// ---------------- task runner ----------------

export interface RunHandle { promise: Promise<TaskResult>; cancel(): void }

export function runImage(file: File, srcFormat: string | null, params: ImageParams, onProgress: OnProgress): RunHandle {
  const handle = new WorkerHandle();
  let canceled = false;
  const promise = (async () => {
    try {
      const id = nextId();
      try {
        const r = await workerCall(handle, { type: 'image', id, file, srcFormat, params }, onProgress);
        return r as unknown as TaskResult;
      } catch (e) {
        if (canceled) throw new TaskError('canceled', 'canceled');
        if (!(e instanceof TaskError) || e.code !== 'unsupported-decode') throw e;
        const bitmap = await decodeOnMain(file);
        if (!bitmap) throw new TaskError('unsupported-decode', 'decode');
        const id2 = nextId();
        const r = await workerCall(handle, { type: 'image', id: id2, file, bitmap, srcFormat, params }, onProgress, [bitmap]);
        return r as unknown as TaskResult;
      }
    } finally { handle.terminate(); }
  })();
  return { promise: promise.then(toResult), cancel() { canceled = true; handle.terminate(); } };
}

function toResult(r: TaskResult | WorkerResponse): TaskResult {
  const m = r as Extract<WorkerResponse, { type: 'result' }>;
  return { blob: m.blob, mime: m.mime, ext: m.ext, info: m.info };
}

export function runGif(file: File, info: MediaInfo, params: GifParams, engine: 'auto' | 'webcodecs' | 'ffmpeg', onProgress: OnProgress): RunHandle {
  let handle: WorkerHandle | null = null;
  let canceled = false;
  let cancelExternal: (() => void) | null = null;
  const attempt = async (source: FrameSourceKind, external?: ExternalKind): Promise<TaskResult> => {
    handle?.terminate();
    handle = new WorkerHandle();
    const h = handle;
    const id = nextId();
    let ext: { pump(m: Extract<WorkerResponse, { type: 'need-frames' }>): void; ack(seq: number): void; close(): void } | null = null;
    try {
      if (source === 'external') {
        ext = await makePump(h, id, file, info, external!, params.speed, () => canceled);
        cancelExternal = () => ext?.close();
        if (canceled) throw new TaskError('canceled', 'canceled');
      }
      const r = await workerCall(h, { type: 'gif', id, file, source, info, params }, onProgress, [], (m) => ext?.pump(m), (m) => ext?.ack(m.seq));
      const res = toResult(r);
      if (source === 'external') res.info.engine = external === 'ffmpeg' ? 'ffmpeg.wasm' : 'HTMLVideoElement';
      return res;
    } finally { ext?.close(); h.terminate(); }
  };
  const promise = (async () => {
    const chain: Array<[FrameSourceKind, ExternalKind?]> = [];
    if (engine === 'ffmpeg') chain.push(['external', 'ffmpeg']);
    else {
      chain.push(info.kind === 'animated' ? ['imagedecoder'] : ['mediabunny']);
      if (engine === 'auto') {
        if (info.kind !== 'animated') chain.push(['external', 'video-element']);
        chain.push(['external', 'ffmpeg']);
      }
    }
    let last: unknown = null;
    for (const [src, ext] of chain) {
      if (canceled) break;
      try { return await attempt(src, ext); } catch (e) {
        last = e;
        if (canceled) break;
        if (!(e instanceof TaskError) || !(FALLBACK_CODES.has(e.code) || e.code === 'no-frames' || e.code === 'failed')) throw e;
      }
    }
    if (canceled) throw new TaskError('canceled', 'canceled');
    throw last ?? new TaskError('failed', 'no engine');
  })();
  return {
    promise,
    cancel() {
      canceled = true;
      cancelExternal?.();
      handle?.terminate();
      ffmpegModule?.terminateFFmpeg();
    },
  };
}

/** Set once ffmpeg-engine has been loaded, so cancellation can stop it synchronously. */
let ffmpegModule: typeof import('./ffmpeg-engine') | null = null;
const loadFfmpeg = async () => (ffmpegModule ??= await import('./ffmpeg-engine'));

async function makePump(h: WorkerHandle, id: string, file: File, info: MediaInfo, kind: ExternalKind, speed: number, isCanceled: () => boolean) {
  let ve: VideoElementFrames | null = null;
  if (kind === 'video-element') {
    ve = await VideoElementFrames.open(file);
    if (!ve) throw new TaskError('unsupported-decode', 'video element');
  } else {
    const { probeFFmpeg } = await loadFfmpeg();
    if (!info.duration || !info.fps) {
      const fi = await probeFFmpeg(file);
      if (!fi) throw new TaskError('unsupported-decode', 'ffmpeg');
      Object.assign(info, { width: fi.width, height: fi.height, duration: fi.duration, fps: fi.fps });
    }
  }
  let active = 0;
  let closed = false;
  const acks = new Map<number, () => void>();
  const waitAck = (s: number) => new Promise<void>((r) => acks.set(s, r));
  return {
    pump(m: Extract<WorkerResponse, { type: 'need-frames' }>) {
      const s = m.seq;
      active = s;
      // The engine abandoned the previous pass early: release its sender so it can exit.
      for (const [k, r] of [...acks]) if (k !== s) { acks.delete(k); r(); }
      const send = (data: ArrayBuffer | null, width = m.width) => {
        h.send({ type: 'frame', id, seq: s, width, height: m.height, data }, data ? [data] : []);
      };
      void (async () => {
        try {
          if (ve) {
            for (const t of m.timestamps) {
              if (closed || active !== s || isCanceled()) return;
              const buf = await ve.frame(t, m.width, m.height);
              const ack = waitAck(s);
              send(buf);
              await ack;
            }
          } else {
            const { ffmpegFrames } = await loadFfmpeg();
            await ffmpegFrames(file, info, m.width, m.height, m.timestamps, speed, async (buf) => {
              if (closed || active !== s || isCanceled()) return false;
              const ack = waitAck(s);
              send(buf);
              await ack;
              return true;
            });
          }
        } catch {
          if (active === s && !closed) send(null, -1);
        }
      })();
    },
    ack(s: number) { const r = acks.get(s); acks.delete(s); r?.(); },
    close() { closed = true; ve?.close(); for (const r of acks.values()) r(); acks.clear(); },
  };
}

export function runVideo(file: File, info: MediaInfo, params: VideoParams, onProgress: OnProgress): RunHandle {
  let handle: WorkerHandle | null = null;
  let canceled = false;
  let usingFfmpeg = false;
  const viaFfmpeg = async (): Promise<TaskResult> => {
    usingFfmpeg = true;
    const ff = await loadFfmpeg();
    let fi = info;
    if (!fi.duration || !fi.videoCodec) {
      const p = await ff.probeFFmpeg(file);
      if (!p) throw new TaskError('unsupported-decode', 'ffmpeg');
      fi = { ...info, ...p };
    }
    try {
      return await ff.ffmpegVideo(file, fi, params, (progress, stage, attempt, detail) => onProgress({ progress, stage, attempt, detail }), () => canceled);
    } catch (e) {
      const err = e as Error & { code?: string };
      throw new TaskError(canceled ? 'canceled' : err.code ?? 'failed', err.message);
    }
  };
  const promise = (async () => {
    if (params.engine === 'ffmpeg') return viaFfmpeg();
    handle = new WorkerHandle();
    try {
      const r = await workerCall(handle, { type: 'video', id: nextId(), file, params }, onProgress);
      return toResult(r);
    } catch (e) {
      if (canceled) throw new TaskError('canceled', 'canceled');
      if (params.engine === 'auto' && e instanceof TaskError && FALLBACK_CODES.has(e.code)) return viaFfmpeg();
      throw e;
    } finally { handle?.terminate(); }
  })();
  return {
    promise,
    cancel() {
      canceled = true;
      handle?.terminate();
      if (usingFfmpeg) ffmpegModule?.terminateFFmpeg();
    },
  };
}
