import { LANGS, DEFAULT_LANG, format, matchLang, langInfo, type Dict, type Key, type Lang } from './i18n';
import { PRESETS, presetById, pickImageFormat, MB, type Preset } from './presets';
import { renderServiceRows, renderFaq, renderPresetOptions, limitLabel, esc } from './static-render';
import type { GifParams, ImageParams, MediaInfo, VideoParams, TaskKind, Engine } from './core/types';
import type { RunHandle, TaskResult, ProgressEvt } from './core/client';

// ------------------------------------------------------------------ i18n
const BASE = import.meta.env.BASE_URL; // e.g. /opus55-media-compressor/
const loaders: Record<Lang, () => Promise<{ default: Dict }>> = {
  ja: () => import('./i18n/ja'), en: () => import('./i18n/en'), zh: () => import('./i18n/zh'),
  ko: () => import('./i18n/ko'), vi: () => import('./i18n/vi'),
};
// The pre-rendered page declares its language; trust it (also correct for 404.html on any path).
const pageLang = (): Lang => LANGS.find((l) => l.tag === document.documentElement.lang)?.code ?? DEFAULT_LANG;
const isRootPage = () => location.pathname === BASE || location.pathname === `${BASE}index.html`;
let lang: Lang = pageLang();
let dict: Dict | null = null;
const t = (k: Key, p?: Record<string, string | number>) => format((dict?.[k] as string) ?? k, p);

const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(`fitsize:${k}`); return v === null ? d : (JSON.parse(v) as T); } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(`fitsize:${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};

const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Array<Node | string>) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of kids) el.append(c);
  return el;
};
const icon = (id: string) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'ico'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', `#${id}`);
  s.append(u);
  return s;
};

function applyStatic() {
  if (!dict) return;
  const info = langInfo(lang);
  document.documentElement.lang = info.tag;
  document.title = t('meta.title');
  document.querySelector('meta[name="description"]')?.setAttribute('content', t('meta.description'));
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n as Key); });
  document.querySelectorAll<HTMLElement>('[data-i18n-attr]').forEach((el) => {
    for (const pair of el.dataset.i18nAttr!.split(',')) {
      const [attr, key] = pair.split(':');
      el.setAttribute(attr, t(key as Key));
    }
  });
  $('#service-rows').innerHTML = renderServiceRows(dict);
  $('#faq-list').innerHTML = renderFaq(dict);
  const presetSel = $<HTMLSelectElement>('#preset');
  presetSel.innerHTML = renderPresetOptions(dict, settings.preset);
  ($<HTMLSelectElement>('#lang')).value = lang;
  document.querySelectorAll<HTMLAnchorElement>('.lang-links a').forEach((a) => {
    if (a.hreflang === info.tag) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  updateFullscreenButton();
  renderLimits();
  for (const j of jobs) j.relabel();
}

async function setLang(l: Lang, persist: boolean) {
  const d = (await loaders[l]()).default;
  lang = l;
  dict = d;
  if (persist) store.set('lang', l);
  const url = `${BASE}${langInfo(l).path}${location.search}${location.hash}`;
  if (!document.querySelector('meta[name="robots"][content="noindex"]') && location.pathname !== `${BASE}${langInfo(l).path}`) history.replaceState(null, '', url);
  document.querySelector('link[rel="manifest"]')?.setAttribute('href', `${BASE}manifest-${l}.webmanifest`);
  applyStatic();
}

// ------------------------------------------------------------------ settings
type VOut = 'both' | 'video' | 'gif';
const settings = {
  preset: store.get('preset', 'github'),
  vout: store.get<VOut>('vout', 'both'),
  imgfmt: store.get('imgfmt', 'auto'),
  custom: store.get('custom', { image: 10, gif: 10, video: 100 }),
};
if (!PRESETS.some((p) => p.id === settings.preset)) settings.preset = 'github';

function currentPreset(): Preset {
  const p = presetById(settings.preset);
  if (p.id !== 'custom') return p;
  const c = settings.custom;
  return { ...p, image: Math.round(c.image * MB), gif: Math.round(c.gif * MB), video: Math.round(c.video * MB) };
}

function renderLimits() {
  if (!dict) return;
  const p = currentPreset();
  const cell = (labelKey: Key, bytes: number) =>
    `<div class="limit${bytes ? '' : ' off'}"><span>${esc(t(labelKey))}</span><strong>${bytes ? limitLabel(bytes) : esc(t('settings.unsupported'))}</strong></div>`;
  $('#limits').innerHTML = cell('settings.image', p.image) + cell('settings.gif', p.gif) + cell('settings.video', p.video);
  $('#preset-note').textContent = p.note ? t(p.note as Key) : '';
  $('#custom-limits').hidden = p.id !== 'custom';
  const noVideo = p.video === 0;
  document.querySelectorAll<HTMLInputElement>('input[name="vout"]').forEach((r) => {
    r.disabled = noVideo && r.value !== 'gif';
    r.checked = noVideo ? r.value === 'gif' : r.value === settings.vout;
  });
}

function bindSettings() {
  const presetSel = $<HTMLSelectElement>('#preset');
  presetSel.value = settings.preset;
  presetSel.addEventListener('change', () => { settings.preset = presetSel.value; store.set('preset', settings.preset); renderLimits(); });
  document.querySelectorAll<HTMLInputElement>('input[name="vout"]').forEach((r) => {
    r.addEventListener('change', () => { if (r.checked) { settings.vout = r.value as VOut; store.set('vout', settings.vout); } });
  });
  const fmt = $<HTMLSelectElement>('#imgfmt');
  fmt.value = settings.imgfmt;
  fmt.addEventListener('change', () => { settings.imgfmt = fmt.value; store.set('imgfmt', fmt.value); });
  for (const k of ['image', 'gif', 'video'] as const) {
    const inp = $<HTMLInputElement>(`#c-${k}`);
    inp.value = String(settings.custom[k]);
    inp.addEventListener('change', () => {
      const v = Number(inp.value);
      if (v > 0) { settings.custom[k] = v; store.set('custom', settings.custom); renderLimits(); }
    });
  }
}

// ------------------------------------------------------------------ formatting
function bytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}
const baseName = (n: string) => n.replace(/\.[^./\\]+$/, '') || 'file';

// ------------------------------------------------------------------ jobs
type Status = 'queued' | 'running' | 'done' | 'error' | 'canceled';
type AnyParams = ImageParams | GifParams | VideoParams;

interface Output {
  id: string;
  type: TaskKind;
  params: AnyParams;
  defaults: AnyParams;
  gifEngine: Engine;
  status: Status;
  progress: ProgressEvt | null;
  result: (TaskResult & { url: string; name: string }) | null;
  error: string | null;
  token: number;
  /** clicks on Cancel / Re-run before this time are ignored */
  armedAt: number;
  handle: RunHandle | null;
  el: HTMLElement;
  parts: Record<string, HTMLElement>;
}

let outSeq = 0;
const jobs: Job[] = [];
const queue: Array<{ job: Job; out: Output }> = [];
let running: { job: Job; out: Output } | null = null;

function defaultImageParams(job: Job): ImageParams {
  const p = currentPreset();
  const src = job.srcFormat;
  let format = settings.imgfmt === 'auto' ? pickImageFormat(p, src, null) : (settings.imgfmt as ImageParams['format']);
  if (format === 'gif' && job.info?.kind !== 'animated' && settings.imgfmt === 'auto' && src !== 'gif') format = 'png';
  return {
    format,
    maxBytes: format === 'gif' ? p.gif : p.image,
    maxWidth: p.recommended?.width ?? 0,
    maxHeight: p.recommended?.height ?? 0,
    quality: 0,
    minQuality: format === 'avif' ? 45 : 70,
    allowResize: true,
    colors: 0,
    dither: 'floyd',
    keepOriginal: true,
  };
}
function defaultGifParams(job: Job): GifParams {
  const p = currentPreset();
  const animated = job.info?.kind === 'animated';
  return {
    // animated sources keep their own frame timing (up to 50 fps); videos default to 15 fps
    maxBytes: p.gif, width: 0, maxWidth: p.recommended?.width ?? 1280, fps: animated ? 50 : 15, start: 0, end: 0, speed: 1,
    colors: 256, dither: 'floyd', loop: true, threshold: 3, autoFps: true,
  };
}
function defaultVideoParams(): VideoParams {
  const p = currentPreset();
  return {
    format: 'mp4-avc', maxBytes: p.video || 100 * MB, shortSide: 0, fps: 0, start: 0, end: 0, audio: true, audioBitrate: 0,
    allowCopy: true, engine: 'auto',
  };
}

type Field =
  | { k: string; l: Key; t: 'num'; min?: number; max?: number; step?: number; scale?: number }
  | { k: string; l: Key; t: 'sel'; o: Array<[string | number, Key | string]> }
  | { k: string; l: Key; t: 'chk' };

const DITHER: Array<[string, Key]> = [['floyd', 'p.dither.floyd'], ['bayer', 'p.dither.bayer'], ['none', 'p.dither.none']];
const ENGINE: Array<[string, Key]> = [['auto', 'p.engine.auto'], ['webcodecs', 'p.engine.webcodecs'], ['ffmpeg', 'p.engine.ffmpeg']];
const FIELDS: Record<TaskKind, Field[]> = {
  image: [
    { k: 'format', l: 'p.format', t: 'sel', o: [['jpeg', 'JPEG (MozJPEG)'], ['png', 'PNG'], ['webp', 'WebP'], ['avif', 'AVIF'], ['gif', 'GIF']] },
    { k: 'maxBytes', l: 'p.maxSize', t: 'num', min: 0.001, step: 0.001, scale: MB },
    { k: 'quality', l: 'p.quality', t: 'num', min: 0, max: 100, step: 1 },
    { k: 'minQuality', l: 'p.minQuality', t: 'num', min: 1, max: 100, step: 1 },
    { k: 'maxWidth', l: 'p.maxWidth', t: 'num', min: 0, step: 1 },
    { k: 'maxHeight', l: 'p.maxHeight', t: 'num', min: 0, step: 1 },
    { k: 'colors', l: 'p.colors', t: 'num', min: 0, max: 256, step: 1 },
    { k: 'dither', l: 'p.dither', t: 'sel', o: DITHER },
    { k: 'allowResize', l: 'p.allowResize', t: 'chk' },
    { k: 'keepOriginal', l: 'p.keepOriginal', t: 'chk' },
  ],
  gif: [
    { k: 'maxBytes', l: 'p.maxSize', t: 'num', min: 0.001, step: 0.001, scale: MB },
    { k: 'width', l: 'p.width', t: 'num', min: 0, max: 4096, step: 1 },
    { k: 'maxWidth', l: 'p.gifMaxWidth', t: 'num', min: 16, max: 4096, step: 1 },
    { k: 'fps', l: 'p.fps', t: 'num', min: 1, max: 50, step: 1 },
    { k: 'start', l: 'p.start', t: 'num', min: 0, step: 0.1 },
    { k: 'end', l: 'p.end', t: 'num', min: 0, step: 0.1 },
    { k: 'speed', l: 'p.speed', t: 'num', min: 0.25, max: 8, step: 0.25 },
    { k: 'colors', l: 'p.colors', t: 'num', min: 2, max: 256, step: 1 },
    { k: 'dither', l: 'p.dither', t: 'sel', o: DITHER },
    { k: 'threshold', l: 'p.threshold', t: 'num', min: 0, max: 64, step: 1 },
    { k: 'engine', l: 'p.engine', t: 'sel', o: ENGINE },
    { k: 'loop', l: 'p.loop', t: 'chk' },
    { k: 'autoFps', l: 'p.autoFps', t: 'chk' },
  ],
  video: [
    { k: 'format', l: 'p.format', t: 'sel', o: [['mp4-avc', 'MP4 (H.264)'], ['mp4-hevc', 'MP4 (H.265 / HEVC)'], ['mp4-av1', 'MP4 (AV1)'], ['webm-vp9', 'WebM (VP9)'], ['webm-av1', 'WebM (AV1)']] },
    { k: 'maxBytes', l: 'p.maxSize', t: 'num', min: 0.001, step: 0.001, scale: MB },
    { k: 'shortSide', l: 'p.resolution', t: 'sel', o: [[0, 'p.auto'], [2160, '2160p'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [540, '540p'], [480, '480p'], [360, '360p'], [240, '240p']] },
    { k: 'fps', l: 'p.fpsVideo', t: 'num', min: 0, max: 120, step: 1 },
    { k: 'start', l: 'p.start', t: 'num', min: 0, step: 0.1 },
    { k: 'end', l: 'p.end', t: 'num', min: 0, step: 0.1 },
    { k: 'audioBitrate', l: 'p.audioBitrate', t: 'num', min: 0, max: 512, step: 8, scale: 1000 },
    { k: 'engine', l: 'p.engine', t: 'sel', o: ENGINE },
    { k: 'audio', l: 'p.audio', t: 'chk' },
    { k: 'allowCopy', l: 'p.allowCopy', t: 'chk' },
  ],
};

const isKey = (s: string): s is Key => !!dict && s in dict;

class Job {
  readonly id = `j${++outSeq}`;
  readonly el: HTMLLIElement;
  info: MediaInfo | null = null;
  kind: 'image' | 'video' | 'animated' | 'unknown' = 'unknown';
  srcFormat: string | null = null;
  outputs: Output[] = [];
  private thumbUrl: string;
  private sub: HTMLElement;
  private outputsEl: HTMLElement;

  constructor(readonly file: File) {
    this.thumbUrl = URL.createObjectURL(file);
    this.sub = h('p', { class: 'job-sub' });
    this.outputsEl = h('div', { class: 'outputs' });
    const removeBtn = h('button', { class: 'icon-btn', type: 'button' }, icon('i-x'));
    removeBtn.addEventListener('click', () => removeJob(this));
    this.el = h('li', { class: 'job' },
      h('div', { class: 'job-head' }, h('div', { class: 'thumb' }, icon('i-file')), h('div', { class: 'job-meta' }, h('p', { class: 'job-name', title: file.name }, file.name), this.sub), removeBtn),
      this.outputsEl);
    this.relabel();
  }

  dispose() {
    URL.revokeObjectURL(this.thumbUrl);
    this.el.querySelectorAll('video').forEach((v) => { v.removeAttribute('src'); v.load(); });
  }

  setThumb() {
    const box = this.el.querySelector('.thumb')!;
    if (this.kind === 'video') {
      const v = h('video', { muted: '', playsinline: '', preload: 'metadata', 'aria-hidden': 'true' }) as HTMLVideoElement;
      v.muted = true;
      v.src = `${this.thumbUrl}#t=0.1`;
      v.onloadeddata = () => box.replaceChildren(v);
    } else {
      const img = h('img', { alt: '', decoding: 'async', width: '56', height: '56' }) as HTMLImageElement;
      img.onload = () => box.replaceChildren(img);
      img.src = this.thumbUrl;
    }
  }

  relabel() {
    const i = this.info;
    const bits = [t(`kind.${this.kind}` as Key), bytes(this.file.size)];
    if (i) {
      bits.push(`${i.width}×${i.height}`);
      if (i.duration) bits.push(t('info.duration', { s: i.duration.toFixed(1) }));
      if (i.fps && this.kind === 'video') bits.push(`${Math.round(i.fps * 100) / 100} fps`);
      if (i.frameCount && this.kind === 'animated') bits.push(t('info.frames', { n: i.frameCount }));
    }
    this.sub.textContent = bits.join(' · ');
    this.el.querySelector('.icon-btn')?.setAttribute('aria-label', `${t('btn.remove')}: ${this.file.name}`);
    for (const o of this.outputs) { buildParams(this, o, true); renderOutput(this, o); }
  }

  addOutput(type: TaskKind, params: AnyParams) {
    const o: Output = {
      id: `o${++outSeq}`, type, params, defaults: structuredClone(params), gifEngine: 'auto', status: 'queued', progress: null,
      result: null, error: null, token: 0, armedAt: 0, handle: null, el: h('div', { class: 'out' }), parts: {},
    };
    const p = o.parts;
    p.tag = h('span', { class: 'tag' });
    p.status = h('span', { class: 'status' });
    p.sizes = h('span', { class: 'sizes' });
    p.pills = h('span', { class: 'out-row' });
    p.progress = h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i'));
    p.notes = h('ul', { class: 'notes' });
    p.err = h('p', { class: 'err-msg', role: 'alert' });
    p.preview = h('div', {});
    p.params = h('div', { class: 'params', id: `${o.id}-params` });
    p.params.hidden = true;
    const lbl = () => h('span', { 'data-l': '' });
    p.download = h('a', { class: 'btn primary sm' }, icon('i-download'), lbl());
    p.copy = h('button', { class: 'btn sm', type: 'button' }, icon('i-copy'), lbl());
    p.toggle = h('button', { class: 'btn sm', type: 'button', 'aria-controls': p.params.id, 'aria-expanded': 'false' }, icon('i-sliders'), lbl());
    p.cancel = h('button', { class: 'btn sm danger', type: 'button' }, icon('i-x'), lbl());
    p.rerun = h('button', { class: 'btn sm', type: 'button' }, icon('i-refresh'), lbl());
    p.copy.addEventListener('click', async () => {
      if (!o.result) return;
      try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': o.result.blob })]); toast(t('btn.copied')); } catch { /* ignore */ }
    });
    p.toggle.addEventListener('click', () => { p.params.hidden = !p.params.hidden; p.toggle.setAttribute('aria-expanded', String(!p.params.hidden)); });
    // Cancel and Re-run share a spot; ignore the second click of a double click / repeated key press.
    p.cancel.addEventListener('click', () => { if (performance.now() >= o.armedAt) cancelOutput(this, o); });
    p.rerun.addEventListener('click', () => { if (performance.now() >= o.armedAt) rerun(this, o); });
    p.actions = h('div', { class: 'actions' }, p.download, p.copy, p.toggle, p.cancel, p.rerun);
    o.el.append(h('div', { class: 'out-row' }, p.tag, p.status, p.sizes, p.pills), p.progress, p.notes, p.err, p.preview, p.actions, p.params);
    this.outputs.push(o);
    this.outputsEl.append(o.el);
    buildParams(this, o);
    renderOutput(this, o);
    return o;
  }
}

function outLabel(o: Output): string {
  if (o.type === 'gif') return 'GIF';
  if (o.type === 'video') return (o.params as VideoParams).format.startsWith('webm') ? 'WebM' : 'MP4';
  return ({ jpeg: 'JPEG', png: 'PNG', webp: 'WebP', avif: 'AVIF', gif: 'GIF' } as const)[(o.params as ImageParams).format];
}

function buildParams(job: Job, o: Output, keepTyped = false) {
  const box = o.parts.params;
  const typed = new Map<string, string | boolean>();
  const focusedId = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).id : '';
  if (keepTyped) box.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select').forEach((el) => {
    typed.set(el.id, el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value);
  });
  box.replaceChildren();
  const values = o.params as unknown as Record<string, unknown>;
  const inputs: Array<[Field, HTMLInputElement | HTMLSelectElement]> = [];
  for (const f of FIELDS[o.type]) {
    const id = `${o.id}-${f.k}`;
    const cur = f.k === 'engine' && o.type === 'gif' ? o.gifEngine : values[f.k];
    if (f.t === 'chk') {
      const inp = h('input', { type: 'checkbox', id }) as HTMLInputElement;
      inp.checked = !!cur;
      box.append(h('label', { class: 'check', for: id }, inp, t(f.l)));
      inputs.push([f, inp]);
    } else if (f.t === 'sel') {
      const sel = h('select', { id }) as HTMLSelectElement;
      for (const [v, lab] of f.o) sel.append(h('option', { value: String(v) }, isKey(String(lab)) ? t(lab as Key) : String(lab)));
      sel.value = String(cur);
      box.append(h('label', { for: id }, h('span', {}, t(f.l)), sel));
      inputs.push([f, sel]);
    } else {
      const inp = h('input', { type: 'number', id, inputmode: 'decimal' }) as HTMLInputElement;
      if (f.min !== undefined) inp.min = String(f.min);
      if (f.max !== undefined) inp.max = String(f.max);
      if (f.step !== undefined) inp.step = String(f.step);
      if (f.k === 'end' || f.k === 'start') { const d = job.info?.duration; if (d) inp.max = d.toFixed(2); }
      const v = Number(cur) / (f.scale ?? 1);
      inp.value = String(Math.round(v * 1000) / 1000);
      box.append(h('label', { for: id }, h('span', {}, t(f.l)), inp));
      inputs.push([f, inp]);
    }
  }
  const apply = h('button', { class: 'btn primary sm', type: 'button' }, icon('i-refresh'), t('p.apply'));
  const reset = h('button', { class: 'btn sm', type: 'button' }, t('p.reset'));
  apply.addEventListener('click', () => {
    const next = { ...values };
    for (const [f, el] of inputs) {
      let v: unknown;
      if (f.t === 'chk') v = (el as HTMLInputElement).checked;
      else if (f.t === 'sel') { const s = el.value; v = /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s; }
      else { const n = Number(el.value); v = Number.isFinite(n) ? Math.max(0, n) * (f.scale ?? 1) : 0; }
      if (f.k === 'engine' && o.type === 'gif') o.gifEngine = v as Engine;
      else next[f.k] = v;
    }
    if (typeof next.maxBytes === 'number') next.maxBytes = Math.max(1000, Math.round(next.maxBytes));
    o.params = next as unknown as AnyParams;
    if (o.type === 'image') {
      const ip = o.params as ImageParams;
      ip.colors = ip.colors ? Math.min(256, Math.max(2, Math.round(ip.colors))) : 0;
      ip.quality = Math.min(100, Math.round(ip.quality));
      ip.minQuality = Math.min(100, Math.max(1, Math.round(ip.minQuality)));
    }
    if (o.type === 'gif' && o.params) {
      const g = o.params as GifParams;
      g.fps = Math.min(50, Math.max(1, g.fps || 1));
      g.colors = Math.min(256, Math.max(2, g.colors || 256));
      g.speed = g.speed > 0 ? g.speed : 1;
    }
    rerun(job, o);
  });
  reset.addEventListener('click', () => {
    o.params = structuredClone(o.defaults);
    o.gifEngine = 'auto';
    buildParams(job, o);
    o.parts.params.hidden = false;
  });
  box.append(h('div', { class: 'row-actions' }, apply, reset));
  for (const [, el] of inputs) {
    const v = typed.get(el.id);
    if (v === undefined) continue;
    if (typeof v === 'boolean') (el as HTMLInputElement).checked = v; else el.value = v;
  }
  if (focusedId) document.getElementById(focusedId)?.focus();
}

function setProgress(o: Output, v: number | null) {
  const bar = o.parts.progress;
  const i = bar.firstElementChild as HTMLElement;
  if (v === null) { bar.classList.add('indeterminate'); bar.removeAttribute('aria-valuenow'); return; }
  bar.classList.remove('indeterminate');
  i.style.width = `${Math.round(v * 100)}%`;
  bar.setAttribute('aria-valuenow', String(Math.round(v * 100)));
}

function btnLabel(btn: HTMLElement, text: string) {
  const span = btn.querySelector('span[data-l]');
  if (span) span.textContent = text;
}

function announce(msg: string) {
  const el = $('#announcer');
  el.textContent = '';
  // re-set on the next frame so repeated identical messages are announced again
  requestAnimationFrame(() => { el.textContent = msg; });
}

function renderOutput(job: Job, o: Output) {
  if (!dict) return;
  const p = o.parts;
  p.tag.textContent = outLabel(o);
  const max = (o.params as { maxBytes: number }).maxBytes;
  const active = o.status === 'running' || o.status === 'queued';
  p.progress.hidden = !active;
  p.progress.setAttribute('aria-label', `${job.file.name} ${outLabel(o)}`);
  p.err.hidden = !o.error;
  p.err.textContent = o.error ?? '';
  p.status.className = 'status';
  const done = o.status === 'done' && !!o.result;
  if (o.status === 'queued') { p.status.textContent = t('status.queued'); setProgress(o, 0); }
  else if (o.status === 'running') {
    const pr = o.progress;
    const stage = pr?.stage && isKey(`stage.${pr.stage}`) ? t(`stage.${pr.stage}` as Key) : t('status.running');
    const att = pr?.attempt ? ` · ${t('attempt', { n: pr.attempt })}` : '';
    p.status.textContent = `${stage}${att}${pr?.detail ? ` · ${pr.detail}` : ''}`;
    setProgress(o, pr && pr.progress > 0 ? pr.progress : null);
  } else if (o.status === 'error') { p.status.textContent = t('status.error'); p.status.classList.add('err'); }
  else if (o.status === 'canceled') { p.status.textContent = t('status.canceled'); }
  else if (done) { p.status.textContent = t('status.done'); p.status.classList.add('ok'); }

  // result summary (rebuilt only when the result or language changes)
  const key = done ? `${o.result!.url}|${lang}` : '';
  if (p.sizes.dataset.key !== key) {
    p.sizes.dataset.key = key;
    p.sizes.textContent = '';
    p.pills.replaceChildren();
    p.notes.replaceChildren();
    if (done) {
      const r = o.result!;
      p.sizes.append(bytes(job.file.size), ' ', h('small', {}, '→'), ' ', bytes(r.blob.size));
      const diff = 1 - r.blob.size / job.file.size;
      const pct = Math.abs(Math.round(diff * 100));
      const smaller = diff >= 0 || pct === 0;
      p.pills.append(h('span', { class: `pill ${smaller ? 'ok' : 'warn'}` }, smaller ? t('result.saved', { p: pct }) : t('result.larger', { p: pct })));
      const fits = r.blob.size <= max;
      p.pills.append(h('span', { class: `pill ${fits ? 'ok' : 'bad'}` }, `${fits ? t('result.fits') : t('result.over')} (≤ ${bytes(max)})`));
      const notes: string[] = [];
      if (!r.info.notes.some(([k]) => k === 'note.resized')) notes.push(`${r.info.width}×${r.info.height}`);
      if (r.info.fps && o.type !== 'image') notes.push(`${r.info.fps} fps`);
      if (r.info.bitrate) notes.push(`${Math.round(r.info.bitrate / 1000)} kbps`);
      if (r.info.colors && o.type === 'gif') notes.push(t('note.colors', { n: r.info.colors }));
      for (const [k, prm] of r.info.notes) notes.push(isKey(k) ? t(k as Key, prm) : k);
      if (r.info.engine) notes.push(r.info.engine);
      for (const n of notes) p.notes.append(h('li', {}, n));
    }
  }

  // preview (created once per result)
  const purl = done ? o.result!.url : '';
  if (p.preview.dataset.url !== purl) {
    p.preview.dataset.url = purl;
    p.preview.replaceChildren();
    if (done) {
      const r = o.result!;
      if (r.mime.startsWith('video/')) {
        const v = h('video', { class: 'preview', controls: '', playsinline: '', preload: 'metadata' }) as HTMLVideoElement;
        v.src = r.url;
        v.setAttribute('aria-label', r.name);
        p.preview.append(v);
      } else {
        const img = h('img', { class: 'preview', alt: r.name, loading: 'lazy', decoding: 'async', width: String(r.info.width), height: String(r.info.height) }) as HTMLImageElement;
        img.src = r.url;
        p.preview.append(img);
      }
    }
  }

  // persistent action buttons: only labels / visibility change, so keyboard focus survives updates
  const hadFocus = p.actions.contains(document.activeElement) ? document.activeElement : null;
  const dl = p.download as HTMLAnchorElement;
  dl.hidden = !done;
  if (done) {
    dl.href = o.result!.url;
    dl.download = o.result!.name;
    btnLabel(dl, `${t('btn.download')} (${o.result!.name.split('.').pop()!.toUpperCase()})`);
  } else dl.removeAttribute('href');
  p.copy.hidden = !(done && o.result!.mime === 'image/png' && 'ClipboardItem' in window && !!navigator.clipboard?.write);
  btnLabel(p.copy, t('btn.copy'));
  btnLabel(p.toggle, t('btn.settings'));
  p.toggle.setAttribute('aria-expanded', String(!p.params.hidden));
  btnLabel(p.cancel, t('btn.cancel'));
  btnLabel(p.rerun, t('btn.rerun'));
  p.cancel.hidden = !active;
  p.rerun.hidden = active;
  p.cancel.setAttribute('aria-label', `${t('btn.cancel')}: ${job.file.name} (${outLabel(o)})`);
  p.rerun.setAttribute('aria-label', `${t('btn.rerun')}: ${job.file.name} (${outLabel(o)})`);
  if (hadFocus && (hadFocus as HTMLElement).hidden) (done ? dl : active ? p.cancel : p.rerun).focus();

  // announce final states once
  if (p.status.dataset.announced !== `${o.status}|${o.token}`) {
    p.status.dataset.announced = `${o.status}|${o.token}`;
    const name = `${job.file.name} → ${outLabel(o)}`;
    if (done) announce(`${name}: ${t('status.done')}, ${bytes(o.result!.blob.size)} (${o.result!.blob.size <= max ? t('result.fits') : t('result.over')})`);
    else if (o.status === 'error') announce(`${name}: ${t('status.error')}. ${o.error ?? ''}`);
  }
}

function errorText(code: string, msg: string): string {
  const k = `err.${code}`;
  return isKey(k) ? t(k as Key) : `${t('err.failed')} ${msg}`;
}

function clearResult(o: Output) {
  if (o.result) URL.revokeObjectURL(o.result.url);
  o.result = null;
}

function rerun(job: Job, o: Output) {
  o.armedAt = performance.now() + 600;
  if (o.status === 'running' || o.status === 'queued') cancelOutput(job, o, true);
  clearResult(o);
  o.error = null;
  o.status = 'queued';
  o.progress = null;
  enqueue(job, o);
  renderOutput(job, o);
}

function cancelOutput(job: Job, o: Output, silent = false) {
  if (!silent) o.armedAt = performance.now() + 600;
  o.token++;
  o.handle?.cancel();
  o.handle = null;
  const qi = queue.findIndex((q) => q.out === o);
  if (qi >= 0) queue.splice(qi, 1);
  if (running?.out === o) running = null;
  o.status = 'canceled';
  if (!silent) renderOutput(job, o);
  pump();
}

function enqueue(job: Job, o: Output) {
  queue.push({ job, out: o });
  pump();
}

function pump() {
  if (running || !queue.length) return;
  const next = queue.shift()!;
  running = next;
  void execute(next.job, next.out).finally(() => {
    // compare the queue entry, not the Output: a re-run of the same Output is a different entry
    if (running === next) running = null;
    pump();
  });
}

async function execute(job: Job, o: Output) {
  const token = ++o.token;
  o.status = 'running';
  o.progress = null;
  renderOutput(job, o);
  let last = 0;
  const onProgress = (pr: ProgressEvt) => {
    if (o.token !== token) return;
    o.progress = pr;
    const now = performance.now();
    if (now - last > 120 || pr.progress >= 1) { last = now; renderOutput(job, o); }
  };
  try {
    const client = await import('./core/client');
    if (o.token !== token) return;
    let res: TaskResult;
    if (o.type === 'image') {
      o.handle = client.runImage(job.file, job.srcFormat, o.params as ImageParams, onProgress);
      res = await o.handle.promise;
    } else if (o.type === 'gif') {
      const gp = o.params as GifParams;
      if (job.kind === 'animated' && job.srcFormat === 'gif' && job.file.size <= gp.maxBytes && sameParams(gp, o.defaults as GifParams)) {
        res = { blob: job.file, mime: 'image/gif', ext: 'gif', info: { width: job.info!.width, height: job.info!.height, notes: [['note.keptOriginal']], attempts: 0 } };
      } else {
        o.handle = client.runGif(job.file, job.info!, gp, o.gifEngine, onProgress);
        res = await o.handle.promise;
      }
    } else {
      o.handle = client.runVideo(job.file, job.info!, o.params as VideoParams, onProgress);
      res = await o.handle.promise;
    }
    if (o.token !== token) return;
    const ext = res.ext;
    const srcExt = job.file.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
    const same = srcExt === ext || (srcExt === 'jpeg' && ext === 'jpg');
    const name = `${baseName(job.file.name)}${same ? '-min' : ''}.${ext}`;
    o.result = { ...res, url: URL.createObjectURL(res.blob), name };
    o.status = 'done';
  } catch (e) {
    if (o.token !== token) return;
    const err = e as Error & { code?: string };
    if (err.code === 'canceled') { o.status = 'canceled'; }
    else { o.status = 'error'; o.error = errorText(err.code ?? 'failed', err.message ?? String(e)); console.warn(e); }
  } finally {
    if (o.token === token) { o.handle = null; renderOutput(job, o); }
  }
}

function sameParams(a: object, b: object) { return JSON.stringify(a) === JSON.stringify(b); }

function createOutputs(job: Job) {
  const p = currentPreset();
  if (job.kind === 'image') job.addOutput('image', defaultImageParams(job));
  else if (job.kind === 'animated') job.addOutput('gif', defaultGifParams(job));
  else if (job.kind === 'video') {
    const vout: VOut = p.video === 0 ? 'gif' : settings.vout;
    if (vout !== 'gif') job.addOutput('video', defaultVideoParams());
    if (vout !== 'video') job.addOutput('gif', defaultGifParams(job));
  }
  for (const o of job.outputs) enqueue(job, o);
}

function showResults() {
  const r = $('#results');
  r.hidden = jobs.length === 0;
}

let probeChain: Promise<unknown> = Promise.resolve();

async function addFiles(files: File[]) {
  if (!files.length) { toast(t('toast.noFiles')); return; }
  await ensureDict();
  const client = await import('./core/client');
  let added = 0;
  for (const f of files) {
    const kind = client.guessKind(f);
    if (kind === 'unknown' && f.type && !f.type.startsWith('image/') && !f.type.startsWith('video/')) { toast(t('toast.unsupported', { name: f.name })); continue; }
    const job = new Job(f);
    job.srcFormat = client.imageFormatOf(f);
    job.kind = kind === 'unknown' ? 'unknown' : kind;
    jobs.push(job);
    $('#jobs').prepend(job.el);
    added++;
    const status = h('p', { class: 'status' }, t('status.probing'));
    job.el.append(status);
    probeChain = probeChain.then(async () => {
      const info = await client.probe(f);
      status.remove();
      if (!jobs.includes(job)) return;
      if (!info) {
        if (kind === 'video') {
          // unknown to the browser: ffmpeg.wasm will probe it
          job.info = { kind: 'video', width: 0, height: 0 };
          job.kind = 'video';
        } else {
          job.el.append(h('p', { class: 'err-msg', role: 'alert' }, t('err.unknown-type')));
          return;
        }
      } else {
        job.info = info;
        job.kind = info.kind === 'animated' ? 'animated' : info.kind;
      }
      job.setThumb();
      job.relabel();
      createOutputs(job);
    });
  }
  showResults();
  if (added) {
    toast(t('toast.added', { n: added }));
    $('#results').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }
}

function removeJob(job: Job) {
  for (const o of job.outputs) { if (o.status === 'running' || o.status === 'queued') cancelOutput(job, o, true); clearResult(o); }
  const i = jobs.indexOf(job);
  if (i >= 0) jobs.splice(i, 1);
  job.dispose();
  job.el.remove();
  showResults();
}

// ------------------------------------------------------------------ toasts
function toast(msg: string, action?: { label: string; run: () => void }, langTag?: string) {
  const el = h('div', { class: 'toast' }, h('span', langTag ? { lang: langTag } : {}, msg));
  if (action) {
    const b = h('button', { type: 'button' }, action.label);
    if (langTag) b.setAttribute('lang', langTag);
    b.addEventListener('click', () => { action.run(); el.remove(); });
    el.append(b);
  }
  $('#toasts').append(el);
  setTimeout(() => el.remove(), action ? 12000 : 3500);
}

// ------------------------------------------------------------------ intake
function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
function nameBlob(b: Blob, i: number): File {
  if (b instanceof File && b.name && !/^image\.(png|jpe?g)$/i.test(b.name)) return b;
  const ext = MIME_EXT[b.type] ?? 'bin';
  return new File([b], `pasted-${stamp()}${i ? `-${i}` : ''}.${ext}`, { type: b.type, lastModified: Date.now() });
}

function bindIntake() {
  const input = $<HTMLInputElement>('#file');
  $('#choose').addEventListener('click', () => input.click());
  input.addEventListener('change', () => { void addFiles(Array.from(input.files ?? [])); input.value = ''; });
  const dz = $('#dropzone');
  dz.addEventListener('click', (e) => { if (e.target === dz) input.click(); });

  const overlay = $('#drop-overlay');
  let depth = 0;
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  window.addEventListener('dragenter', (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; overlay.hidden = false; dz.classList.add('drag'); });
  window.addEventListener('dragover', (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; });
  window.addEventListener('dragleave', (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) { overlay.hidden = true; dz.classList.remove('drag'); } });
  window.addEventListener('drop', (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; overlay.hidden = true; dz.classList.remove('drag');
    const items = Array.from(e.dataTransfer?.items ?? []);
    const files: File[] = [];
    for (const it of items) {
      if (it.kind !== 'file') continue;
      const entry = (it as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory: boolean } | null }).webkitGetAsEntry?.();
      const f = it.getAsFile();
      if (entry?.isDirectory) { if (f) toast(t('toast.unsupported', { name: f.name })); continue; }
      if (f) files.push(f);
    }
    void addFiles(items.length ? files : Array.from(e.dataTransfer?.files ?? []));
  });

  window.addEventListener('paste', (e: ClipboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    const files: File[] = [];
    const dt = e.clipboardData;
    if (!dt) return;
    for (const f of Array.from(dt.files)) files.push(f);
    if (!files.length) for (const it of Array.from(dt.items)) { if (it.kind === 'file') { const f = it.getAsFile(); if (f) files.push(f); } }
    if (!files.length) return;
    e.preventDefault();
    void addFiles(files.map((f, i) => nameBlob(f, i)));
  });

  $('#paste').addEventListener('click', async () => {
    try {
      const items = await navigator.clipboard.read();
      const files: File[] = [];
      for (const it of items) {
        const type = it.types.find((x) => x.startsWith('image/') || x.startsWith('video/'));
        if (type) files.push(nameBlob(await it.getType(type), files.length));
      }
      if (!files.length) toast(t('toast.noFiles'));
      else void addFiles(files);
    } catch { toast(t('toast.pasteDenied')); }
  });

  // PWA file handlers
  const lq = (window as unknown as { launchQueue?: { setConsumer(cb: (p: { files: Array<{ getFile(): Promise<File> }> }) => void): void } }).launchQueue;
  lq?.setConsumer(async (params) => {
    if (!params.files?.length) return;
    const files = await Promise.all(params.files.map((f) => f.getFile()));
    void addFiles(files);
  });

  // Web Share Target (files were stashed by the service worker)
  const qs = new URLSearchParams(location.search);
  if (qs.has('share-target')) {
    history.replaceState(null, '', location.pathname);
    void (async () => {
      try {
        const cache = await caches.open('share-target');
        const keys = await cache.keys();
        const files: File[] = [];
        for (const k of keys) {
          const r = await cache.match(k);
          if (r) {
            const name = decodeURIComponent(r.headers.get('x-name') ?? 'shared');
            files.push(new File([await r.blob()], name, { type: r.headers.get('x-type') ?? '' }));
          }
          await cache.delete(k);
        }
        if (files.length) void addFiles(files);
      } catch { /* ignore */ }
    })();
  }

  $('#download-all').addEventListener('click', async () => {
    // snapshot: results may change (re-run) while blobs are being read
    const done = jobs.flatMap((j) => j.outputs).filter((o) => o.status === 'done' && o.result).map((o) => ({ name: o.result!.name, blob: o.result!.blob }));
    if (!done.length) return;
    const { zip } = await import('fflate');
    const files: Record<string, [Uint8Array, { level: 0 }]> = {};
    for (const r of done) {
      let n = r.name, k = 1;
      while (files[n]) n = r.name.replace(/(\.[^.]+)$/, `-${k++}$1`);
      files[n] = [new Uint8Array(await r.blob.arrayBuffer()), { level: 0 }];
    }
    zip(files, (err, data) => {
      if (err) { toast(t('err.failed')); return; }
      const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/zip' }));
      const a = h('a', { href: url, download: `fitsize-${stamp()}.zip` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    });
  });
  $('#rerun-all').addEventListener('click', () => {
    for (const j of jobs) {
      for (const o of j.outputs) {
        o.params = o.type === 'image' ? defaultImageParams(j) : o.type === 'gif' ? defaultGifParams(j) : defaultVideoParams();
        o.defaults = structuredClone(o.params);
        buildParams(j, o);
        rerun(j, o);
      }
    }
  });
  $('#clear-all').addEventListener('click', () => { for (const j of [...jobs]) removeJob(j); });
}

// ------------------------------------------------------------------ fullscreen
function updateFullscreenButton() {
  const btn = $('#fullscreen');
  if (!btn) return;
  if (!document.fullscreenEnabled) { btn.hidden = true; return; }
  const on = !!document.fullscreenElement;
  const label = t(on ? 'nav.exitFullscreen' : 'nav.fullscreen');
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);
  btn.setAttribute('aria-pressed', String(on));
  btn.querySelector('use')?.setAttribute('href', on ? '#i-shrink' : '#i-expand');
}
function bindFullscreen() {
  $('#fullscreen').addEventListener('click', () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined);
  });
  document.addEventListener('fullscreenchange', updateFullscreenButton);
}

// ------------------------------------------------------------------ boot
let dictPromise: Promise<void> | null = null;
function ensureDict() {
  dictPromise ??= loaders[lang]().then((m) => { dict = m.default; });
  return dictPromise;
}

function langHint() {
  const pref = store.get<Lang | null>('lang', null);
  if (pref) return;
  const best = matchLang(navigator.languages ?? [navigator.language]);
  if (!best || best === lang) return;
  void loaders[best]().then((m) => {
    toast(m.default.langHint, { label: `${langInfo(best).native} →`, run: () => void setLang(best, true) }, langInfo(best).tag);
  });
}

let wantReload = false;

function boot() {
  bindSettings();
  bindIntake();
  bindFullscreen();
  const sel = $<HTMLSelectElement>('#lang');
  sel.value = lang;
  sel.addEventListener('change', () => void setLang(sel.value as Lang, true));
  document.querySelectorAll<HTMLAnchorElement>('.lang-links a').forEach((a) => {
    a.addEventListener('click', (e) => {
      const l = LANGS.find((x) => x.tag === a.hreflang);
      if (!l) return;
      e.preventDefault();
      void setLang(l.code, true);
      scrollTo({ top: 0 });
    });
  });
  const pref = store.get<Lang | null>('lang', null);
  void ensureDict().then(() => {
    // A saved choice only overrides the x-default root page; explicit language URLs are respected.
    if (pref && pref !== lang && isRootPage() && LANGS.some((l) => l.code === pref)) void setLang(pref, false);
    else {
      renderLimits();
      updateFullscreenButton();
      const idle = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
      if (idle) idle(langHint, { timeout: 4000 }); else setTimeout(langHint, 1500);
    }
  });
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    addEventListener('load', () => {
      navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE }).then((reg) => {
        reg.addEventListener('updatefound', () => {
          const w = reg.installing;
          w?.addEventListener('statechange', () => {
            if (w.state === 'installed' && navigator.serviceWorker.controller) {
              toast(t('toast.update'), { label: t('toast.reload'), run: () => { wantReload = true; w.postMessage({ type: 'SKIP_WAITING' }); } });
            }
          });
        });
      }).catch(() => undefined);
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (wantReload) { wantReload = false; location.reload(); return; }
        // Another tab activated a new version: this tab's code is now stale.
        if (hadController) toast(t('toast.update'), { label: t('toast.reload'), run: () => location.reload() });
      });
    });
  }
}

boot();
