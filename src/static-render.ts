/** Pure string renderers shared by the build (static pre-rendering per language) and the runtime. */
import { PRESETS, MB, MiB, type Preset } from './presets';
import type { Dict } from './i18n';

export const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function limitLabel(bytes: number): string {
  if (bytes === MB - 1) return '< 1 MB';
  if (bytes % MiB === 0) return `${bytes / MiB} MiB`;
  if (bytes % MB === 0) return `${bytes / MB} MB`;
  return `${(bytes / MB).toFixed(1)} MB`;
}

export function presetName(p: Preset, d: Dict): string {
  const k = `preset.${p.id}` as keyof Dict;
  return (d[k] as string | undefined) ?? p.name;
}

export function formatsLabel(p: Preset, d: Dict): string {
  if (p.formats === '*') return d['services.any'];
  return p.formats.map((f) => (f === 'jpeg' ? 'JPEG' : f.toUpperCase())).join(', ');
}

export function renderServiceRows(d: Dict): string {
  return PRESETS.filter((p) => p.id !== 'custom').map((p) => {
    const unv = p.unverified ? ` <abbr title="${esc(d['services.unverified'])}">*</abbr>` : '';
    const video = p.video ? limitLabel(p.video) : esc(d['services.notSupported']);
    const src = p.source[0] ? `<a href="${esc(p.source[0])}" rel="noopener" target="_blank">${esc(d['services.source'])}</a>` : '';
    return `<tr><th scope="row">${esc(presetName(p, d))}${unv}</th><td>${limitLabel(p.image)}</td><td>${limitLabel(p.gif)}</td><td>${video}</td><td>${esc(formatsLabel(p, d))}</td><td>${src}</td></tr>`;
  }).join('');
}

export const FAQ_COUNT = 8;
export const FEATURE_COUNT = 6;
export const GUIDE_COUNT = 4;

export function renderFaq(d: Dict): string {
  let s = '';
  for (let i = 1; i <= FAQ_COUNT; i++) {
    const q = d[`faq.${i}.q` as keyof Dict], a = d[`faq.${i}.a` as keyof Dict];
    s += `<details class="faq-item"${i === 1 ? ' open' : ''}><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`;
  }
  return s;
}

export function renderPresetOptions(d: Dict, selected: string): string {
  return PRESETS.map((p) => `<option value="${p.id}"${p.id === selected ? ' selected' : ''}>${esc(presetName(p, d))}</option>`).join('');
}
