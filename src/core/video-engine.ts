/**
 * Video → MP4/WebM under a byte limit using WebCodecs (hardware accelerated) via Mediabunny.
 * - Remux (no re-encode) when the source already fits and codecs are compatible (e.g. .mov → .mp4).
 * - Otherwise compute the bitrate budget from the limit and duration, choose the largest resolution that
 *   keeps enough bits per pixel, encode, verify the size and retry with a corrected bitrate.
 */
import {
  Input, Output, Conversion, ALL_FORMATS, BlobSource, BufferTarget, Mp4OutputFormat, WebMOutputFormat,
  Quality, canEncodeAudio, canEncodeVideo, type InputVideoTrack, type InputAudioTrack, type VideoCodec, type AudioCodec,
} from 'mediabunny';
import type { MediaInfo, ResultInfo, VideoParams, VideoFormat } from './types';
import type { Report } from './image-engine';

export class EngineError extends Error {
  constructor(public code: string, message?: string) { super(message ?? code); }
}

export function parseFormat(f: VideoFormat): { container: 'mp4' | 'webm'; codec: VideoCodec; audio: AudioCodec; ext: string; mime: string } {
  switch (f) {
    case 'mp4-hevc': return { container: 'mp4', codec: 'hevc', audio: 'aac', ext: 'mp4', mime: 'video/mp4' };
    case 'mp4-av1': return { container: 'mp4', codec: 'av1', audio: 'aac', ext: 'mp4', mime: 'video/mp4' };
    case 'webm-vp9': return { container: 'webm', codec: 'vp9', audio: 'opus', ext: 'webm', mime: 'video/webm' };
    case 'webm-av1': return { container: 'webm', codec: 'av1', audio: 'opus', ext: 'webm', mime: 'video/webm' };
    default: return { container: 'mp4', codec: 'avc', audio: 'aac', ext: 'mp4', mime: 'video/mp4' };
  }
}

/** Minimum / generous bits-per-pixel per codec. */
const BPP: Record<string, { min: number; max: number }> = {
  avc: { min: 0.05, max: 0.16 },
  hevc: { min: 0.035, max: 0.11 },
  vp9: { min: 0.035, max: 0.11 },
  av1: { min: 0.028, max: 0.09 },
};

const LADDER = [2160, 1440, 1080, 720, 540, 480, 360, 240];

let aacRegistered = false;
async function ensureAac() {
  if (aacRegistered) return true;
  if (await canEncodeAudio('aac').catch(() => false)) { aacRegistered = true; return true; }
  try {
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
    aacRegistered = true;
    return true;
  } catch { return false; }
}

export async function probeWithMediabunny(file: Blob): Promise<MediaInfo | null> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) return null;
    const at = await input.getPrimaryAudioTrack();
    const first = Math.max(0, await input.getFirstTimestamp().catch(() => 0));
    const duration = (await input.computeDuration()) - first;
    let fps = 30;
    try {
      const stats = await vt.computePacketStats(240);
      if (isFinite(stats.averagePacketRate) && stats.averagePacketRate > 0) fps = stats.averagePacketRate;
    } catch { /* keep default */ }
    return {
      kind: 'video',
      width: vt.displayWidth, height: vt.displayHeight, duration, fps,
      videoCodec: vt.codec, audioCodec: at?.codec ?? null, hasAudio: !!at,
      container: await input.getMimeType().catch(() => undefined),
      canDecode: typeof VideoDecoder !== 'undefined' && (await vt.canDecode().catch(() => false)),
    };
  } finally {
    input.dispose();
  }
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

export function planResolution(srcW: number, srcH: number, fps: number, videoBps: number, codec: string, shortSide: number): [number, number] {
  const short = Math.min(srcW, srcH);
  const scaleFor = (s: number) => Math.min(1, s / short);
  if (shortSide > 0) {
    const s = scaleFor(shortSide);
    return [even(srcW * s), even(srcH * s)];
  }
  const minBpp = (BPP[codec] ?? BPP.avc).min;
  const candidates = [short, ...LADDER.filter((l) => l < short)];
  for (const c of candidates) {
    const s = scaleFor(c);
    const w = srcW * s, h = srcH * s;
    if (videoBps / (w * h * fps) >= minBpp) return [even(w), even(h)];
  }
  const s = scaleFor(Math.min(short, 240));
  return [even(srcW * s), even(srcH * s)];
}

export async function convertVideo(
  file: Blob, p: VideoParams, report: Report, signal: { canceled: boolean; onCancel?: () => void },
): Promise<{ blob: Blob; mime: string; ext: string; info: ResultInfo }> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') throw new EngineError('no-webcodecs');
  const fmt = parseFormat(p.format);
  const notes: ResultInfo['notes'] = [];
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    let vt: InputVideoTrack | null;
    try { vt = await input.getPrimaryVideoTrack(); } catch { throw new EngineError('unsupported-container'); }
    if (!vt) throw new EngineError('no-video');
    if (!(await vt.canDecode())) throw new EngineError('unsupported-decode', String(vt.codec));
    const at: InputAudioTrack | null = p.audio ? await input.getPrimaryAudioTrack() : null;
    // Work on a 0-based timeline even when the source's first timestamp is not 0.
    const first = Math.max(0, await input.getFirstTimestamp().catch(() => 0));
    const fullDur = (await input.computeDuration()) - first;
    if ((p.start || 0) >= fullDur || (p.end > 0 && p.end <= (p.start || 0))) throw new EngineError('bad-range');
    const start = Math.max(0, p.start || 0);
    const end = p.end > 0 ? Math.min(p.end, fullDur) : fullDur;
    const dur = Math.max(0.05, end - start);
    const trimmed = start > 0.001 || end < fullDur - 0.01;
    const trim = trimmed ? { start: first + start, end: first + end } : undefined;
    const srcW = vt.displayWidth, srcH = vt.displayHeight;
    let srcFps = 30;
    try {
      const st = await vt.computePacketStats(240);
      if (isFinite(st.averagePacketRate) && st.averagePacketRate > 0) srcFps = st.averagePacketRate;
    } catch { /* ignore */ }
    const max = p.maxBytes;

    const mkOutput = () => new Output({
      format: fmt.container === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
      target: new BufferTarget(),
    });

    let attempts = 0;
    const run = async (video: object, audio: object): Promise<Uint8Array> => {
      if (signal.canceled) throw new EngineError('canceled');
      attempts++;
      const output = mkOutput();
      const conv = await Conversion.init({
        input, output, tracks: 'primary', trim, showWarnings: false,
        video: video as never, audio: audio as never,
      });
      const videoDiscard = conv.discardedTracks.find((d) => d.track.isVideoTrack());
      if (!conv.isValid || videoDiscard) {
        const r = videoDiscard?.reason ?? 'invalid';
        throw new EngineError(r === 'undecodable_source_codec' ? 'unsupported-decode' : 'unsupported-encode', r);
      }
      if (at && conv.discardedTracks.some((d) => d.track.isAudioTrack()) && !notes.some((n) => n[0] === 'note.audioDropped')) {
        notes.push(['note.audioDropped']);
      }
      signal.onCancel = () => { void conv.cancel(); };
      conv.onProgress = (pr) => report(Math.min(0.99, pr), 'video', attempts);
      try {
        await conv.execute();
      } catch (e) {
        if (signal.canceled) throw new EngineError('canceled');
        throw new EngineError('unsupported-encode', e instanceof Error ? e.message : String(e));
      } finally {
        signal.onCancel = undefined;
      }
      const buf = (output.target as BufferTarget).buffer;
      // a container with no media (e.g. a trim window without packets) is not a result
      if (!buf || buf.byteLength < 2048) throw new EngineError('no-frames', 'empty output');
      return new Uint8Array(buf);
    };

    // ---- 1) remux (lossless) ----
    const srcCodec = vt.codec;
    const audioCopyable = !at || at.codec === fmt.audio || (fmt.container === 'mp4' && at.codec === 'mp3');
    if (p.allowCopy && !trimmed && p.shortSide === 0 && p.fps === 0 && file.size <= max * 1.02 && srcCodec === fmt.codec) {
      if (!audioCopyable && at) await ensureAac();
      report(0, 'remux', 1);
      try {
        const out = await run({}, at ? (audioCopyable ? {} : { codec: fmt.audio, quality: new Quality({ bitrate: 128e3 }) }) : { discard: true });
        if (out.length <= max) {
          notes.push(['note.remuxed']);
          report(1, 'done', attempts);
          return { blob: new Blob([out as Uint8Array<ArrayBuffer>], { type: fmt.mime }), mime: fmt.mime, ext: fmt.ext, info: { width: srcW, height: srcH, notes, attempts, engine: 'WebCodecs', codec: fmt.codec } };
        }
      } catch (e) {
        if ((e as EngineError).code === 'canceled') throw e;
      }
    }

    // ---- 2) transcode with size targeting ----
    if (!(await canEncodeVideo(fmt.codec, { width: Math.min(srcW, 1280), height: Math.min(srcH, 720) }).catch(() => false))) {
      throw new EngineError('unsupported-encode', fmt.codec);
    }
    if (at && fmt.audio === 'aac' && !(await ensureAac())) notes.push(['note.audioDropped']);

    const totalBps = (max * 8) / dur;
    let audioBps = 0;
    if (at) {
      audioBps = p.audioBitrate > 0 ? p.audioBitrate
        : totalBps > 3e6 ? 160e3 : totalBps > 1.2e6 ? 128e3 : totalBps > 500e3 ? 96e3 : totalBps > 200e3 ? 64e3 : 48e3;
    }
    const srcAudioBps = at ? ((await at.getAverageBitrate().catch(() => null)) ?? (await at.getBitrate().catch(() => null))) : null;
    const copyAudio = !!at && audioCopyable && at.codec === fmt.audio && !!srcAudioBps && srcAudioBps <= audioBps * 1.1;
    if (copyAudio && srcAudioBps) audioBps = srcAudioBps;

    const overhead = 24_000 + dur * 1500;
    const budget = (bytes: number) => ((bytes - overhead) * 8) / dur - audioBps;
    let videoBps = budget(max * 0.975);
    if (videoBps < 60_000 && at && !copyAudio && p.audioBitrate === 0 && audioBps > 32e3) {
      audioBps = 32e3;
      videoBps = budget(max * 0.975);
    }
    let dropAudio = false;
    if (videoBps < 30_000 && at) {
      dropAudio = true;
      audioBps = 0;
      videoBps = budget(max * 0.975);
      notes.push(['note.audioRemovedForSize']);
    }
    if (videoBps < 30_000) throw new EngineError('cannot-fit', 'bitrate');

    let fps = Math.min(p.fps > 0 ? p.fps : srcFps, srcFps, 60);
    let [w, h] = planResolution(srcW, srcH, fps, videoBps, fmt.codec, p.shortSide);
    // still starved at the smallest auto size? lower the frame rate
    if (p.shortSide === 0 && p.fps === 0 && fps > 30 && videoBps / (w * h * fps) < (BPP[fmt.codec] ?? BPP.avc).min) {
      fps = 30;
      [w, h] = planResolution(srcW, srcH, fps, videoBps, fmt.codec, 0);
      notes.push(['note.fpsReduced', { fps }]);
    }
    // never spend more than a generous quality level needs
    const srcVideoBps = (await vt.getAverageBitrate().catch(() => null)) ?? ((file.size * 8) / fullDur - (srcAudioBps ?? 0));
    let cap = (BPP[fmt.codec] ?? BPP.avc).max * w * h * fps;
    if (srcCodec === fmt.codec && srcVideoBps > 0 && w >= srcW * 0.99) cap = Math.min(cap, srcVideoBps * 1.05);
    else if (srcVideoBps > 0 && w >= srcW * 0.99) cap = Math.min(cap, srcVideoBps * (srcCodec === 'avc' ? 1.1 : 1.6));
    const capped = videoBps > cap;
    if (capped) videoBps = Math.max(cap, 100_000);

    let best: Uint8Array | null = null;
    let bestBps = 0, bestW = w, bestH = h, bestFps = fps;
    for (let i = 0; i < 6; i++) {
      const video = {
        codec: fmt.codec, width: w, height: h, fit: 'fill' as const, forceTranscode: true,
        ...(fps < srcFps - 0.5 ? { frameRate: fps } : {}),
        quality: new Quality({ bitrate: Math.round(videoBps), bitrateMode: 'variable' }),
      };
      const audio = at && !dropAudio
        ? copyAudio ? {} : { codec: fmt.audio, quality: new Quality({ bitrate: Math.round(audioBps) }) }
        : { discard: true };
      const out = await run(video, audio);
      const size = out.length;
      if (size <= max) {
        if (!best || size > best.length) { best = out; bestBps = videoBps; bestW = w; bestH = h; bestFps = fps; }
        if (capped || size >= max * 0.9 || i >= 2) break;
        // undershoot: spend the headroom (bounded)
        const grow = (max * 0.975 - overhead) / Math.max(1, size - overhead);
        const next = Math.min(videoBps * Math.min(1.35, grow), cap);
        if (next <= videoBps * 1.03) break;
        videoBps = next;
      } else {
        // overshoot: scale bitrate down proportionally with a safety margin
        const ratio = (max * 0.96 - overhead) / Math.max(1, size - overhead);
        let nextBps = videoBps * Math.min(0.97, ratio);
        // The encoder cannot go that low at this size: shrink the picture (and frame rate) instead.
        const minBpp = (BPP[fmt.codec] ?? BPP.avc).min;
        if (!best && p.shortSide === 0 && (nextBps < 30_000 || nextBps / (w * h * fps) < minBpp * 0.5) && Math.min(w, h) > 96) {
          const s = Math.sqrt(Math.max(0.3, Math.min(0.8, ratio)));
          w = Math.max(64, even(w * s)); h = Math.max(64, even(h * s));
          if (p.fps === 0 && fps > 15) { fps = 15; if (!notes.some((n) => n[0] === 'note.fpsReduced')) notes.push(['note.fpsReduced', { fps }]); }
          nextBps = Math.max(nextBps, 30_000);
        }
        videoBps = nextBps;
        if (videoBps < 30_000) break;
        if (best) break;
      }
    }
    if (!best) throw new EngineError('cannot-fit', 'video');
    w = bestW; h = bestH; fps = bestFps;
    if (w < srcW) notes.push(['note.resized', { w, h }]);
    report(1, 'done', attempts);
    return {
      blob: new Blob([best as Uint8Array<ArrayBuffer>], { type: fmt.mime }), mime: fmt.mime, ext: fmt.ext,
      info: { width: w, height: h, notes, attempts, bitrate: Math.round(bestBps), fps: Math.round(fps * 100) / 100, engine: 'WebCodecs', codec: fmt.codec },
    };
  } finally {
    input.dispose();
  }
}
