/** Shared types between the UI thread and the media worker. */

export type DitherMode = 'none' | 'bayer' | 'floyd';
export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'gif';
export type VideoFormat = 'mp4-avc' | 'mp4-hevc' | 'mp4-av1' | 'webm-vp9' | 'webm-av1';
export type Engine = 'auto' | 'webcodecs' | 'ffmpeg';

export interface ImageParams {
  format: ImageFormat;
  /** Hard upper bound of the output in bytes. */
  maxBytes: number;
  /** 0 = no limit. */
  maxWidth: number;
  /** 0 = no limit. */
  maxHeight: number;
  /** 0 = automatic (highest quality that fits), otherwise fixed 1-100. */
  quality: number;
  /** Lowest quality the automatic search may use before it starts reducing the resolution. */
  minQuality: number;
  /** Allow automatic downscaling when the quality floor still does not fit. */
  allowResize: boolean;
  /** PNG/GIF palette size. 0 = automatic (PNG: lossless first). */
  colors: number;
  dither: DitherMode;
  /** Return the original file untouched if it already satisfies every constraint. */
  keepOriginal: boolean;
}

export interface GifParams {
  maxBytes: number;
  /** Output width. 0 = automatic (largest that fits). */
  width: number;
  /** Upper bound for the automatic width. */
  maxWidth: number;
  fps: number;
  /** Seconds. */
  start: number;
  /** Seconds. 0 = until the end. */
  end: number;
  /** Playback speed multiplier (2 = twice as fast, half the frames). */
  speed: number;
  colors: number;
  dither: DitherMode;
  loop: boolean;
  /** Inter-frame change threshold (0 = exact). Higher = smaller file, more ghosting. */
  threshold: number;
  /** Allow lowering the frame rate when even a small width does not fit. */
  autoFps: boolean;
}

export interface VideoParams {
  format: VideoFormat;
  maxBytes: number;
  /** Short side in pixels (e.g. 720 for 720p). 0 = automatic. */
  shortSide: number;
  /** 0 = keep the source frame rate (capped at 60). */
  fps: number;
  start: number;
  /** 0 = until the end. */
  end: number;
  audio: boolean;
  /** bits per second, 0 = automatic. */
  audioBitrate: number;
  /** Remux without re-encoding when the source already fits. */
  allowCopy: boolean;
  engine: Engine;
}

export interface MediaInfo {
  kind: 'image' | 'video' | 'animated';
  width: number;
  height: number;
  /** seconds */
  duration?: number;
  fps?: number;
  frameCount?: number;
  videoCodec?: string | null;
  audioCodec?: string | null;
  hasAudio?: boolean;
  /** container / mime as detected */
  container?: string;
  canDecode?: boolean;
}

export interface ResultInfo {
  width: number;
  height: number;
  /** Notes are i18n keys with optional params, e.g. ['note.keptOriginal'] */
  notes: Array<[string, Record<string, string | number>?]>;
  attempts: number;
  quality?: number;
  colors?: number;
  fps?: number;
  bitrate?: number;
  engine?: string;
  codec?: string;
}

export type TaskKind = 'image' | 'gif' | 'video';

export type FrameSourceKind = 'mediabunny' | 'imagedecoder' | 'external';

export type WorkerRequest =
  | { type: 'probe'; id: string; file: Blob }
  | { type: 'image'; id: string; file: Blob; bitmap?: ImageBitmap; srcFormat: string | null; params: ImageParams }
  | { type: 'gif'; id: string; file: Blob; source: FrameSourceKind; info: MediaInfo; params: GifParams }
  | { type: 'video'; id: string; file: Blob; params: VideoParams }
  | { type: 'frame'; id: string; seq: number; width: number; height: number; data: ArrayBuffer | null };

export type WorkerResponse =
  | { type: 'probe'; id: string; info: MediaInfo | null; error?: string }
  | { type: 'progress'; id: string; progress: number; stage: string; attempt?: number; detail?: string }
  | { type: 'result'; id: string; blob: Blob; mime: string; ext: string; info: ResultInfo }
  | { type: 'error'; id: string; code: string; message: string }
  | { type: 'need-frames'; id: string; seq: number; width: number; height: number; timestamps: number[] }
  | { type: 'frame-ack'; id: string; seq: number };

/** Error codes that make the client retry with a different engine. */
export const FALLBACK_CODES = new Set(['unsupported-decode', 'unsupported-encode', 'unsupported-container', 'no-webcodecs']);
