/// <reference lib="webworker" />
/** Media worker: probing, image compression, GIF generation and WebCodecs video conversion. */
import type { WorkerRequest, WorkerResponse, MediaInfo } from './types';
import { compressImage, MIME, EXT } from './image-engine';
import { makeGif, type FrameSource } from './gif-engine';
import { convertVideo, probeWithMediabunny, EngineError } from './video-engine';
import { mediabunnySource, imageDecoderSource, externalSource } from './frame-sources';

declare const self: DedicatedWorkerGlobalScope;

const post = (m: WorkerResponse, transfer: Transferable[] = []) => self.postMessage(m, transfer);

// ---- inbox for externally supplied frames ----
type InFrame = { seq: number; width: number; height: number; data: ArrayBuffer | null };
const frameQueue: InFrame[] = [];
let frameWaiter: { seq: number; resolve: (f: InFrame) => void } | null = null;
let currentSeq = 0;
const inbox = {
  wait(seq: number): Promise<InFrame> {
    currentSeq = seq;
    for (let i = 0; i < frameQueue.length; i++) {
      if (frameQueue[i].seq < seq) { frameQueue.splice(i, 1); i--; continue; }
      if (frameQueue[i].seq === seq) return Promise.resolve(frameQueue.splice(i, 1)[0]);
    }
    return new Promise((resolve) => { frameWaiter = { seq, resolve }; });
  },
};

const signal = { canceled: false, onCancel: undefined as undefined | (() => void) };

async function detectImage(file: Blob): Promise<MediaInfo | null> {
  if (typeof ImageDecoder !== 'undefined' && file.type && /gif|webp|png|apng|avif/.test(file.type)) {
    try {
      if (await ImageDecoder.isTypeSupported(file.type)) {
        const dec = new ImageDecoder({ data: await file.arrayBuffer(), type: file.type });
        await dec.tracks.ready;
        await dec.completed;
        const tr = dec.tracks.selectedTrack;
        const { image } = await dec.decode({ frameIndex: 0 });
        const info: MediaInfo = {
          kind: tr && tr.frameCount > 1 ? 'animated' : 'image',
          width: image.displayWidth, height: image.displayHeight, frameCount: tr?.frameCount ?? 1,
        };
        image.close();
        dec.close();
        return info;
      }
    } catch { /* fall back */ }
  }
  try {
    const bmp = await createImageBitmap(file);
    const info: MediaInfo = { kind: 'image', width: bmp.width, height: bmp.height, frameCount: 1 };
    bmp.close();
    return info;
  } catch { return null; }
}

async function handle(msg: WorkerRequest) {
  const id = msg.id;
  const report = (progress: number, stage: string, attempt?: number, detail?: string) =>
    post({ type: 'progress', id, progress, stage, attempt, detail });
  try {
    switch (msg.type) {
      case 'probe': {
        const isVideo = /^video\//.test(msg.file.type) || /\.(mov|mp4|m4v|webm|mkv|avi|wmv|flv|3gp|ts|mts|m2ts|ogv)$/i.test((msg.file as File).name ?? '');
        let info: MediaInfo | null = null;
        if (isVideo) {
          info = await probeWithMediabunny(msg.file).catch(() => null);
        } else {
          info = await detectImage(msg.file);
          if (!info) info = await probeWithMediabunny(msg.file).catch(() => null);
        }
        post({ type: 'probe', id, info });
        return;
      }
      case 'image': {
        signal.canceled = false;
        let bitmap = msg.bitmap;
        if (!bitmap) {
          try { bitmap = await createImageBitmap(msg.file, { imageOrientation: 'from-image' }); }
          catch { throw new EngineError('unsupported-decode'); }
        }
        const { blob, info } = await compressImage(bitmap, msg.file, msg.srcFormat, msg.params, report, signal);
        bitmap.close();
        post({ type: 'result', id, blob, mime: MIME[msg.params.format], ext: EXT[msg.params.format], info });
        return;
      }
      case 'gif': {
        signal.canceled = false;
        let src: FrameSource;
        if (msg.source === 'mediabunny') src = await mediabunnySource(msg.file);
        else if (msg.source === 'imagedecoder') src = await imageDecoderSource(msg.file);
        else src = externalSource(id, {
          width: msg.info.width, height: msg.info.height, duration: msg.info.duration ?? 1, fps: msg.info.fps ?? 30,
        }, (m) => self.postMessage(m), inbox);
        try {
          const { blob, info } = await makeGif(src, msg.params, report, signal);
          info.engine = msg.source === 'mediabunny' ? 'WebCodecs' : msg.source === 'imagedecoder' ? 'ImageDecoder' : info.engine;
          post({ type: 'result', id, blob, mime: 'image/gif', ext: 'gif', info });
        } finally { src.dispose(); }
        return;
      }
      case 'video': {
        signal.canceled = false;
        const r = await convertVideo(msg.file, msg.params, report, signal);
        post({ type: 'result', id, blob: r.blob, mime: r.mime, ext: r.ext, info: r.info });
        return;
      }
    }
  } catch (e) {
    const err = e as Error & { code?: string; detail?: string };
    const code = signal.canceled ? 'canceled' : err.code ?? (err.message === 'canceled' ? 'canceled' : 'failed');
    post({ type: 'error', id, code, message: `${err.message ?? e}${err.detail ? ` (${err.detail})` : ''}` });
  }
}

self.onmessage = (ev: MessageEvent<WorkerRequest | { type: 'cancel' }>) => {
  const msg = ev.data;
  if (msg.type === 'cancel') {
    signal.canceled = true;
    signal.onCancel?.();
    return;
  }
  if (msg.type === 'frame') {
    const f: InFrame = { seq: msg.seq, width: msg.width, height: msg.height, data: msg.data };
    if (f.seq < currentSeq) return;
    if (frameWaiter && frameWaiter.seq === f.seq) { const w = frameWaiter; frameWaiter = null; w.resolve(f); }
    else frameQueue.push(f);
    return;
  }
  void handle(msg);
};
