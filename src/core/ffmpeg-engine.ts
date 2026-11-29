/**
 * ffmpeg.wasm fallback (single-threaded core, works without cross-origin isolation).
 * Used when WebCodecs is missing or cannot decode/encode the input (e.g. AVI, WMV, ProRes, old browsers).
 * The input file is mounted with WORKERFS, so it is never copied into WebAssembly memory.
 */
import type { FFmpeg } from '@ffmpeg/ffmpeg';
import type { MediaInfo, ResultInfo, VideoParams } from './types';
import { parseFormat, planResolution } from './video-engine';

type Progress = (p: number, stage: string, attempt?: number, detail?: string) => void;

let instance: Promise<FFmpeg> | null = null;
let logs: string[] = [];

export function ffmpegBase(): string {
  return `${import.meta.env.BASE_URL}ffmpeg/`;
}

async function getFFmpeg(onLoad?: (p: number) => void): Promise<FFmpeg> {
  if (!instance) {
    instance = (async () => {
      const { FFmpeg } = await import('@ffmpeg/ffmpeg');
      const ff = new FFmpeg();
      ff.on('log', ({ message }) => { logs.push(message); if (logs.length > 400) logs = logs.slice(-200); });
      onLoad?.(0.05);
      const base = new URL(ffmpegBase(), location.href).href;
      const v = `?v=${__FFMPEG_CORE_VERSION__}`; // versioned so a cached core never outlives an upgrade
      await ff.load({ coreURL: `${base}ffmpeg-core.js${v}`, wasmURL: `${base}ffmpeg-core.wasm${v}` });
      onLoad?.(0.1);
      return ff;
    })();
    instance.catch(() => { instance = null; });
  }
  return instance;
}

export function terminateFFmpeg() {
  if (instance) {
    void instance.then((ff) => ff.terminate()).catch(() => undefined);
    instance = null;
  }
}

let mountSeq = 0;
async function withInput<T>(ff: FFmpeg, file: Blob, fn: (path: string) => Promise<T>): Promise<T> {
  const dir = `/in${++mountSeq}`;
  const ext = ((file as File).name?.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? 'bin').toLowerCase();
  const named = new File([file], `input.${ext}`, { type: file.type });
  await ff.createDir(dir);
  await ff.mount('WORKERFS' as never, { files: [named] }, dir);
  try {
    return await fn(`${dir}/input.${ext}`);
  } finally {
    await ff.unmount(dir).catch(() => undefined);
    await ff.deleteDir(dir).catch(() => undefined);
  }
}

function parseInfo(text: string): MediaInfo | null {
  const d = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const v = text.match(/Stream #\d+:\d+[^:]*: Video: ([a-z0-9_]+)[^\n]*?(\d{2,5})x(\d{2,5})/);
  if (!v) return null;
  const fps = text.match(/(\d+(?:\.\d+)?) fps/);
  const a = text.match(/Stream #\d+:\d+[^:]*: Audio: ([a-z0-9_]+)/);
  const rot = text.match(/rotate\s*:\s*(-?\d+)|rotation of (-?\d+(?:\.\d+)?) degrees/);
  let w = Number(v[2]), h = Number(v[3]);
  const r = rot ? Math.abs(Number(rot[1] ?? rot[2])) % 180 : 0;
  if (r === 90) [w, h] = [h, w];
  return {
    kind: 'video', width: w, height: h,
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0,
    fps: fps ? Number(fps[1]) : 30,
    videoCodec: v[1], audioCodec: a?.[1] ?? null, hasAudio: !!a, canDecode: true,
  };
}

export async function probeFFmpeg(file: Blob): Promise<MediaInfo | null> {
  const ff = await getFFmpeg();
  return withInput(ff, file, async (path) => {
    logs = [];
    await ff.exec(['-hide_banner', '-i', path]).catch(() => undefined);
    return parseInfo(logs.join('\n'));
  });
}

/** Decodes frames to raw RGBA for the GIF encoder (frames are delivered in order). */
export async function ffmpegFrames(
  file: Blob, info: MediaInfo, w: number, h: number, timestamps: number[], speed: number,
  onFrame: (data: ArrayBuffer | null) => Promise<boolean>,
): Promise<void> {
  const ff = await getFFmpeg();
  const step = timestamps.length > 1 ? timestamps[1] - timestamps[0] : speed / 10;
  const rate = 1 / step;
  const fsz = w * h * 4;
  // Decode in bounded chunks (≈128 MB of raw frames each) instead of the whole clip at once.
  const perChunk = Math.max(1, Math.floor(128e6 / fsz));
  void info;
  await withInput(ff, file, async (path) => {
    let last: ArrayBuffer | null = null;
    for (let c = 0; c < timestamps.length; c += perChunk) {
      const n = Math.min(perChunk, timestamps.length - c);
      const out = `/frames_${w}x${h}_${c}.raw`;
      await ff.exec([
        '-hide_banner', '-ss', timestamps[c].toFixed(3), '-i', path, '-t', (step * n).toFixed(3), '-an', '-sn',
        '-vf', `fps=${rate.toFixed(5)},scale=${w}:${h}:flags=lanczos`, '-frames:v', String(n), '-pix_fmt', 'rgba', '-f', 'rawvideo', out,
      ]);
      let data: Uint8Array | null = null;
      try { data = (await ff.readFile(out)) as Uint8Array; } catch { data = null; }
      await ff.deleteFile(out).catch(() => undefined);
      const got = data ? Math.floor(data.length / fsz) : 0;
      for (let i = 0; i < n; i++) {
        const frame: ArrayBuffer | null = i < got ? data!.slice(i * fsz, (i + 1) * fsz).buffer : last ? last.slice(0) : null;
        if (i < got) last = frame;
        if (!(await onFrame(frame))) return;
      }
    }
  });
}

export async function ffmpegVideo(
  file: Blob, info: MediaInfo, p: VideoParams, report: Progress, canceled: () => boolean,
): Promise<{ blob: Blob; mime: string; ext: string; info: ResultInfo }> {
  report(0, 'loading-ffmpeg');
  const ff = await getFFmpeg((x) => report(x, 'loading-ffmpeg'));
  const fmt = parseFormat(p.format);
  const notes: ResultInfo['notes'] = [];
  const full = info.duration || 1;
  if ((p.start || 0) >= full || (p.end > 0 && p.end <= (p.start || 0))) throw Object.assign(new Error('bad-range'), { code: 'bad-range' });
  const start = Math.max(0, p.start || 0);
  const end = p.end > 0 ? Math.min(p.end, full) : full;
  const dur = Math.max(0.05, end - start);
  const max = p.maxBytes;
  const outName = `out.${fmt.ext}`;
  let attempts = 0;
  const curDur = dur;
  const onProg = ({ time }: { time: number }) => {
    const t = time / 1e6;
    if (t > 0) report(Math.min(0.99, t / curDur), 'video', attempts);
  };
  ff.on('progress', onProg);

  try {
  return await withInput(ff, file, async (path) => {
    const exec = async (args: string[]): Promise<Uint8Array | null> => {
      if (canceled()) throw Object.assign(new Error('canceled'), { code: 'canceled' });
      attempts++;
      logs = [];
      const rc = await ff.exec(args);
      if (rc !== 0) return null;
      const data = (await ff.readFile(outName)) as Uint8Array;
      await ff.deleteFile(outName).catch(() => undefined);
      return data;
    };
    const trimArgs = (start > 0 || end < full - 0.01) ? ['-ss', start.toFixed(3)] : [];
    const tArgs = trimArgs.length ? ['-t', dur.toFixed(3)] : [];
    const codecName = (info.videoCodec ?? '').toLowerCase();
    const srcMatches = (fmt.codec === 'avc' && codecName === 'h264') || (fmt.codec === 'hevc' && codecName === 'hevc') || codecName === fmt.codec;
    const audioOk = !info.hasAudio || !p.audio || (fmt.container === 'mp4' ? /aac|mp3/.test(info.audioCodec ?? '') : /opus|vorbis/.test(info.audioCodec ?? ''));

    // remux
    if (p.allowCopy && !trimArgs.length && p.shortSide === 0 && p.fps === 0 && file.size <= max * 1.02 && srcMatches) {
      report(0, 'remux', 1);
      const out = await exec(['-hide_banner', '-i', path, '-map', '0:v:0', ...(p.audio ? ['-map', '0:a:0?'] : ['-an']),
        '-c:v', 'copy', ...(audioOk ? ['-c:a', 'copy'] : fmt.container === 'mp4' ? ['-c:a', 'aac', '-b:a', '128k'] : ['-c:a', 'libopus', '-b:a', '128k']),
        ...(fmt.container === 'mp4' ? ['-movflags', '+faststart'] : []), outName]);
      if (out && out.length <= max) {
        notes.push(['note.remuxed']);
        report(1, 'done', attempts);
        return { blob: new Blob([out as Uint8Array<ArrayBuffer>], { type: fmt.mime }), mime: fmt.mime, ext: fmt.ext, info: { width: info.width, height: info.height, notes, attempts, engine: 'ffmpeg.wasm', codec: fmt.codec } };
      }
    }

    const hasAudio = !!info.hasAudio && p.audio;
    const totalBps = (max * 8) / dur;
    const audioBps = hasAudio ? (p.audioBitrate > 0 ? p.audioBitrate : totalBps > 3e6 ? 160e3 : totalBps > 1.2e6 ? 128e3 : totalBps > 500e3 ? 96e3 : totalBps > 200e3 ? 64e3 : 48e3) : 0;
    const overhead = 24_000 + dur * 1500;
    let videoBps = ((max * 0.97 - overhead) * 8) / dur - audioBps;
    if (videoBps < 30_000) throw Object.assign(new Error('cannot-fit'), { code: 'cannot-fit' });
    const srcFps = info.fps || 30;
    const fps = Math.min(p.fps > 0 ? p.fps : srcFps, srcFps, 60);
    const [w, h] = planResolution(info.width, info.height, fps, videoBps, fmt.codec === 'avc' ? 'avc' : 'vp9', p.shortSide);
    const srcBps = (file.size * 8) / full;
    let cap = 0.16 * w * h * fps;
    if (w >= info.width * 0.99) cap = Math.min(cap, srcBps * (srcMatches ? 1.05 : 1.6));
    cap = Math.max(cap, 100_000);
    const capped = videoBps > cap;
    if (capped) videoBps = cap;
    // ffmpeg.wasm only ships libx264 / libx265 / libvpx; AV1 falls back to the closest container default
    const vcodec = fmt.container === 'webm' ? ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1']
      : fmt.codec === 'hevc' ? ['-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1'] : ['-c:v', 'libx264', '-preset', 'veryfast'];
    if (fmt.codec === 'av1') notes.push(['note.codecFallback', { codec: fmt.container === 'webm' ? 'VP9' : 'H.264' }]);
    const acodec = hasAudio ? (fmt.container === 'mp4' ? ['-c:a', 'aac'] : ['-c:a', 'libopus']) : ['-an'];

    let best: Uint8Array | null = null;
    let bestBps = 0;
    for (let i = 0; i < 3; i++) {
      const vb = Math.round(videoBps);
      const out = await exec(['-hide_banner', ...trimArgs, '-i', path, ...tArgs, '-map', '0:v:0', ...(hasAudio ? ['-map', '0:a:0?'] : []),
        ...vcodec, '-b:v', `${vb}`, '-maxrate', `${Math.round(vb * 1.4)}`, '-bufsize', `${Math.round(vb * 2)}`,
        '-vf', `scale=${w}:${h}:flags=lanczos${fps < srcFps - 0.5 ? `,fps=${fps}` : ''}`, '-pix_fmt', 'yuv420p',
        ...acodec, ...(hasAudio ? ['-b:a', `${Math.round(audioBps)}`] : []),
        ...(fmt.container === 'mp4' ? ['-movflags', '+faststart'] : []), outName]);
      if (!out) throw Object.assign(new Error(logs.slice(-5).join(' ')), { code: 'failed' });
      if (out.length <= max) {
        if (!best || out.length > best.length) { best = out; bestBps = videoBps; }
        if (capped || out.length >= max * 0.9) break;
        videoBps *= Math.min(1.3, (max * 0.97 - overhead) / Math.max(1, out.length - overhead));
      } else {
        videoBps *= Math.min(0.97, (max * 0.96 - overhead) / Math.max(1, out.length - overhead));
        if (best) break;
      }
    }
    if (!best) throw Object.assign(new Error('cannot-fit'), { code: 'cannot-fit' });
    if (w < info.width) notes.push(['note.resized', { w, h }]);
    report(1, 'done', attempts);
    return {
      blob: new Blob([best as Uint8Array<ArrayBuffer>], { type: fmt.mime }), mime: fmt.mime, ext: fmt.ext,
      info: { width: w, height: h, notes, attempts, bitrate: Math.round(bestBps), fps, engine: 'ffmpeg.wasm', codec: fmt.container === 'webm' ? 'vp9' : fmt.codec === 'hevc' ? 'hevc' : 'avc' },
    };
  });
  } finally {
    ff.off('progress', onProg);
  }
}
