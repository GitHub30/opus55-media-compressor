/**
 * Vite plugin: renders the HTML template once per language (static, crawlable pages with localized
 * <head>, OGP, hreflang and JSON-LD), inlines the CSS, and emits manifests, sitemap, robots.txt and llms.txt.
 */
import type { Plugin } from 'vite';
type OutputAsset = { type: 'asset'; source: string | Uint8Array; fileName: string };
type OutputBundle = Record<string, { type: string } & Partial<OutputAsset>>;
import { LANGS, type Dict, type Lang, type LangInfo } from '../src/i18n';
import ja from '../src/i18n/ja';
import en from '../src/i18n/en';
import zh from '../src/i18n/zh';
import ko from '../src/i18n/ko';
import vi from '../src/i18n/vi';
import { esc, renderFaq, renderServiceRows, renderPresetOptions, limitLabel, presetName, formatsLabel, FAQ_COUNT, FEATURE_COUNT, GUIDE_COUNT } from '../src/static-render';
import { PRESETS, presetById } from '../src/presets';

const DICTS: Record<Lang, Dict> = { ja, en, zh, ko, vi };
const DEFAULT_PRESET = 'github';

interface Opts { base: string; site: string }

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

function head(l: LangInfo, d: Dict, o: Opts): string {
  const url = `${o.site}${l.path}`;
  const og = `${o.site}og/og-${l.code}.png`;
  const alts = LANGS.map((x) => `<link rel="alternate" hreflang="${x.tag}" href="${o.site}${x.path}">`).join('\n')
    + `\n<link rel="alternate" hreflang="x-default" href="${o.site}">`;
  const features = Array.from({ length: FEATURE_COUNT }, (_, i) => d[`features.${i + 1}.t` as keyof Dict]);
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebApplication',
        '@id': `${url}#app`,
        name: 'FitSize',
        alternateName: d['meta.short'],
        url,
        description: d['meta.description'],
        applicationCategory: 'MultimediaApplication',
        applicationSubCategory: 'Image and video compressor',
        operatingSystem: 'Any (web browser)',
        browserRequirements: 'Requires JavaScript and WebAssembly. WebCodecs recommended.',
        inLanguage: l.tag,
        isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        featureList: features,
        image: og,
        screenshot: og,
        softwareHelp: `${url}#faq`,
        author: { '@type': 'Person', name: 'GitHub30', url: 'https://github.com/GitHub30' },
        sameAs: ['https://github.com/GitHub30/opus55-media-compressor'],
      },
      {
        '@type': 'WebSite', '@id': `${o.site}#website`, url: o.site, name: 'FitSize',
        inLanguage: LANGS.map((x) => x.tag),
      },
      {
        '@type': 'FAQPage', '@id': `${url}#faq`, inLanguage: l.tag,
        mainEntity: Array.from({ length: FAQ_COUNT }, (_, i) => ({
          '@type': 'Question',
          name: d[`faq.${i + 1}.q` as keyof Dict],
          acceptedAnswer: { '@type': 'Answer', text: d[`faq.${i + 1}.a` as keyof Dict] },
        })),
      },
      {
        '@type': 'HowTo', '@id': `${url}#guide`, name: `${d['guide.title']} — FitSize`, inLanguage: l.tag,
        totalTime: 'PT1M', tool: [{ '@type': 'HowToTool', name: 'Web browser' }],
        step: Array.from({ length: GUIDE_COUNT }, (_, i) => ({ '@type': 'HowToStep', position: i + 1, text: d[`guide.${i + 1}` as keyof Dict] })),
      },
    ],
  };
  return [
    `<title>${esc(d['meta.title'])}</title>`,
    `<meta name="description" content="${esc(d['meta.description'])}">`,
    `<meta name="robots" content="index, follow, max-image-preview:large">`,
    `<link rel="canonical" href="${url}">`,
    alts,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="FitSize">`,
    `<meta property="og:title" content="${esc(d['meta.title'])}">`,
    `<meta property="og:description" content="${esc(d['meta.description'])}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${og}">`,
    `<meta property="og:image:type" content="image/png">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${esc(d['meta.ogAlt'])}">`,
    `<meta property="og:locale" content="${l.locale}">`,
    ...LANGS.filter((x) => x.code !== l.code).map((x) => `<meta property="og:locale:alternate" content="${x.locale}">`),
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(d['meta.title'])}">`,
    `<meta name="twitter:description" content="${esc(d['meta.description'])}">`,
    `<meta name="twitter:image" content="${og}">`,
    `<meta name="twitter:image:alt" content="${esc(d['meta.ogAlt'])}">`,
    `<link rel="manifest" href="${o.base}manifest-${l.code}.webmanifest">`,
    `<link rel="ard" href="${o.base}ard.json" type="application/json">`,
    `<link rel="help" href="${o.base}llms.txt" type="text/plain" title="llms.txt">`,
    `<script type="application/ld+json">${json(ld)}</script>`,
  ].join('\n');
}

export function renderPage(template: string, code: Lang, o: Opts): string {
  const l = LANGS.find((x) => x.code === code)!;
  const d = DICTS[code];
  const tr = (k: string) => (d[k as keyof Dict] as string | undefined) ?? k;
  let html = template;
  html = html.replace(/<html lang="[^"]*"/, `<html lang="${l.tag}"`);
  html = html.replace('<!--i18n-head-->', head(l, d, o));
  html = html.replace('<a class="brand" href="/" data-home>', `<a class="brand" href="${o.base}${l.path}" data-home>`);
  // element text
  html = html.replace(/<([a-z][a-z0-9]*)\b([^>]*\bdata-i18n="([^"]+)"[^>]*)><\/\1>/g, (_m, tag: string, attrs: string, key: string) => `<${tag}${attrs}>${esc(tr(key))}</${tag}>`);
  // attributes
  html = html.replace(/\bdata-i18n-attr="([^"]+)"/g, (m, spec: string) => {
    const extra = spec.split(',').map((p) => { const [a, k] = p.split(':'); return `${a}="${esc(tr(k))}"`; }).join(' ');
    return `${m} ${extra}`;
  });
  const p = presetById(DEFAULT_PRESET);
  const cell = (k: keyof Dict, b: number) => `<div class="limit${b ? '' : ' off'}"><span>${esc(d[k] as string)}</span><strong>${b ? limitLabel(b) : esc(d['settings.unsupported'])}</strong></div>`;
  html = html
    .replace('<!--i18n:langs-->', LANGS.map((x) => `<option value="${x.code}" lang="${x.tag}"${x.code === code ? ' selected' : ''}>${esc(x.native)}</option>`).join(''))
    .replace('<!--i18n:langlinks-->', LANGS.map((x) => `<li><a href="${o.base}${x.path}" hreflang="${x.tag}" lang="${x.tag}"${x.code === code ? ' aria-current="page"' : ''}>${esc(x.native)}</a></li>`).join(''))
    .replace('<!--i18n:presets-->', renderPresetOptions(d, DEFAULT_PRESET))
    .replace('<!--i18n:limits-->', cell('settings.image', p.image) + cell('settings.gif', p.gif) + cell('settings.video', p.video))
    .replace('<!--i18n:presetnote-->', p.note ? esc(d[p.note as keyof Dict] as string) : '')
    .replace('<!--i18n:services-->', renderServiceRows(d))
    .replace('<!--i18n:faq-->', renderFaq(d));
  return html;
}

function manifest(l: LangInfo, d: Dict, o: Opts) {
  const imageTypes: Record<string, string[]> = {
    'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/gif': ['.gif'], 'image/webp': ['.webp'], 'image/avif': ['.avif'],
    'image/bmp': ['.bmp'], 'image/heic': ['.heic', '.heif'],
  };
  const videoTypes: Record<string, string[]> = {
    'video/mp4': ['.mp4', '.m4v'], 'video/quicktime': ['.mov'], 'video/webm': ['.webm'], 'video/x-matroska': ['.mkv'], 'video/x-msvideo': ['.avi'],
  };
  return {
    id: o.base,
    name: `FitSize — ${d['meta.short']}`,
    short_name: 'FitSize',
    description: d['meta.description'],
    lang: l.tag,
    dir: 'ltr',
    start_url: `${o.base}${l.path}?source=pwa`,
    scope: o.base,
    display: 'fullscreen',
    display_override: ['fullscreen', 'standalone', 'minimal-ui'],
    orientation: 'any',
    background_color: '#0b0f1a',
    theme_color: '#4f46e5',
    categories: ['photo', 'productivity', 'utilities'],
    icons: [
      { src: `${o.base}icons/icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${o.base}icons/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `${o.base}icons/maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: `${o.base}favicon.svg`, sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
    screenshots: [
      { src: `${o.base}og/og-${l.code}.png`, sizes: '1200x630', type: 'image/png', form_factor: 'wide', label: d['meta.ogAlt'] },
    ],
    share_target: {
      action: `${o.base}${l.path}share-target`,
      method: 'POST',
      enctype: 'multipart/form-data',
      params: { files: [{ name: 'media', accept: ['image/*', 'video/*', ...Object.values(imageTypes).flat(), ...Object.values(videoTypes).flat()] }] },
    },
    file_handlers: [{ action: `${o.base}${l.path}`, accept: { ...imageTypes, ...videoTypes } }],
    launch_handler: { client_mode: 'focus-existing' },
  };
}

function sitemap(o: Opts): string {
  const today = new Date().toISOString().slice(0, 10);
  const alts = LANGS.map((x) => `    <xhtml:link rel="alternate" hreflang="${x.tag}" href="${o.site}${x.path}"/>`).join('\n')
    + `\n    <xhtml:link rel="alternate" hreflang="x-default" href="${o.site}"/>`;
  const urls = LANGS.map((l) => `  <url>\n    <loc>${o.site}${l.path}</loc>\n    <lastmod>${today}</lastmod>\n${alts}\n  </url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
}

function robots(o: Opts): string {
  const bots = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot', 'Bingbot', 'Googlebot'];
  return `# FitSize — all content may be crawled, indexed and used to answer questions.\nUser-agent: *\nAllow: /\n\n${bots.map((b) => `User-agent: ${b}\nAllow: /`).join('\n\n')}\n\nSitemap: ${o.site}sitemap.xml\n`;
}

function llms(o: Opts, full: boolean): string {
  const d = en;
  const dj = ja;
  const rows = PRESETS.filter((p) => p.id !== 'custom').map((p) =>
    `| ${presetName(p, d)} | ${limitLabel(p.image)} | ${limitLabel(p.gif)} | ${p.video ? limitLabel(p.video) : 'not supported (convert to GIF)'} | ${formatsLabel(p, d)} | ${p.source[0] ?? ''} |`).join('\n');
  const faq = (dd: Dict, level: string) => Array.from({ length: FAQ_COUNT }, (_, i) => `${level} ${dd[`faq.${i + 1}.q` as keyof Dict]}\n\n${dd[`faq.${i + 1}.a` as keyof Dict]}`).join('\n\n');
  const intro = `# FitSize\n\n> ${d['meta.description']}\n\nFitSize is a free, privacy-first web app that compresses images and videos so they land just under the upload limit of a chosen service (GitHub, GitLab, Bitbucket, Redmine, Qiita, Zenn, note, Hatena Blog, Ameba Blog, livedoor Blog or a custom limit) at the highest possible quality. Everything runs locally in the browser (WebAssembly: MozJPEG, libwebp, libavif, oxipng, ffmpeg.wasm; WebCodecs via Mediabunny). No file is uploaded.\n\n- Video → animated GIF under a size limit (e.g. Qiita 10 MB): palette optimisation, inter-frame diffing, dithering, automatic width/fps search.\n- Video → MP4 (H.264/HEVC/AV1) or WebM (VP9/AV1) under a limit (GitHub: 10 MB on free plans, 100 MB on paid plans); lossless remux when possible (MOV → MP4).\n- Images → JPEG, PNG, WebP, AVIF or GIF under a limit (e.g. GitHub social preview < 1 MB); WebP → PNG, HEIC → JPEG.\n- Searches quality, resolution and frame rate to maximise quality within the limit; keeps the original when it already fits.\n- Input by file picker, drag & drop, clipboard paste, PWA share target and file handlers; installable full-screen PWA that works offline.\n`;
  const links = `\n## Pages\n\n${LANGS.map((l) => `- [FitSize (${l.native})](${o.site}${l.path}): ${DICTS[l.code]['meta.short']}`).join('\n')}\n\n## Docs\n\n- [Agent skill](${o.site}skill.md): how an AI agent can operate the app, with preset values and limits\n- [Full reference](${o.site}llms-full.txt): upload limits by service and FAQ in English and Japanese\n- [Source code](https://github.com/GitHub30/opus55-media-compressor): Vite + TypeScript\n\n## Optional\n\n- [Agentic Resource Discovery manifest](${o.site}ard.json)\n- [Sitemap](${o.site}sitemap.xml)\n`;
  if (!full) return intro + links;
  return `${intro}\n## Upload limits by service (checked November 2026)\n\n| Service | Image | GIF | Video | Formats | Source |\n|---|---|---|---|---|---|\n${rows}\n\nUndocumented “MB” values are treated as 10^6 bytes.\n\n## FAQ\n\n${faq(d, '###')}\n\n## よくある質問（日本語）\n\n${faq(dj, '###')}\n${links}`;
}

function ard(o: Opts) {
  return {
    entries: [{
      identifier: `urn:air:${new URL(o.site).hostname}:fitsize:media-compressor`,
      displayName: 'FitSize — compress images and videos to fit upload limits',
      type: 'text/markdown; profile="urn:air:agent-skills"',
      url: `${o.site}skill.md`,
      description: 'Browser-only tool that compresses or converts images and videos (video → GIF, MOV → MP4, WebP → PNG, MP4/WebM, JPEG/PNG/WebP/AVIF) to the highest quality that still fits an upload limit such as GitHub, Qiita, Zenn or Redmine. Nothing is uploaded.',
      representativeQueries: [
        'compress a video to under 10 MB for a GitHub issue',
        'convert a screen recording to a GIF under Qiita\'s 10 MB limit',
        'convert a .mov file to .mp4 in the browser',
        'convert WebP to PNG without uploading',
        'make a GitHub social preview image under 1 MB',
      ],
      capabilities: ['VideoToGif', 'VideoCompression', 'ImageCompression', 'FormatConversion'],
      tags: ['video', 'gif', 'image', 'compression', 'webassembly', 'webcodecs', 'pwa'],
      version: '1.0.0',
      updatedAt: '2026-11-29T00:00:00Z',
    }],
  };
}

function skill(o: Opts): string {
  const d = en;
  const rows = PRESETS.map((p) => `| \`${p.id}\` | ${presetName(p, d)} | ${limitLabel(p.image)} | ${limitLabel(p.gif)} | ${p.video ? limitLabel(p.video) : 'n/a (GIF)'} |`).join('\n');
  return `---
name: fitsize-media-compressor
description: Compress or convert images and videos so they fit a service's upload limit (GitHub, GitLab, Bitbucket, Redmine, Qiita, Zenn, note, Hatena Blog, Ameba Blog, livedoor Blog or a custom limit) at the highest quality, entirely in the browser with the FitSize web app.
---

# FitSize — media compressor (agent skill)

Use this when a user needs a video turned into a GIF, a video compressed under a size limit, MOV → MP4, WebP → PNG, or an image under a byte limit. All processing happens locally in the browser; files are never uploaded.

## Operate the web app

1. Open ${o.site} (Japanese) or a localized page: ${LANGS.filter((l) => l.path).map((l) => `${o.site}${l.path}`).join(', ')}.
2. Choose the destination in \`select#preset\` (values below). This sets the byte limits.
3. Optional: choose the video output with \`input[name=vout]\` (\`both\` = MP4 and GIF, \`video\`, \`gif\`) and the image format with \`select#imgfmt\` (\`auto\`, \`jpeg\`, \`png\`, \`webp\`, \`avif\`, \`gif\`).
4. Provide files through \`input#file\` (multiple allowed), drag and drop, or paste (Ctrl/⌘+V).
5. Processing starts automatically. Each result appears in \`#jobs .out\`; finished outputs have \`.status.ok\` and a download link \`a[download]\`.
6. To change quality, width, fps, start/end, speed, codec, etc., open the output's parameters panel, edit, and press the re-run button.

## Destinations (\`select#preset\` values)

| value | service | image | GIF | video |
|---|---|---|---|---|
${rows}

Undocumented “MB” is treated as 10^6 bytes. Outputs are always at or below the limit; when the original already fits it is kept unchanged.
`;
}

function inlineCss(html: string, bundle: OutputBundle, base: string, used: Set<string>): string {
  return html.replace(/<link rel="stylesheet"(?: crossorigin)? href="([^"]+\.css)">/g, (m, href: string) => {
    const file = href.startsWith(base) ? href.slice(base.length) : href.replace(/^\//, '');
    const asset = bundle[file] as OutputAsset | undefined;
    if (!asset || asset.type !== 'asset') return m;
    used.add(file);
    return `<style>${String(asset.source).replace(/\/\*# sourceMappingURL=[^*]+\*\//, '')}</style>`;
  });
}

export function htmlI18n(o: Opts): Plugin {
  let isBuild = false;
  return {
    name: 'fitsize-html-i18n',
    enforce: 'post',
    configResolved(c) { isBuild = c.command === 'build'; },
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        if (isBuild) return html;
        const seg = (ctx.originalUrl ?? '/').replace(o.base, '').split('/')[0];
        const code = (LANGS.find((x) => x.path === `${seg}/`)?.code ?? 'ja') as Lang;
        return renderPage(html, code, { ...o, site: `http://localhost:5173${o.base}` });
      },
    },
    generateBundle(_opts, rawBundle) {
      const bundle = rawBundle as unknown as OutputBundle;
      const idx = bundle['index.html'] as OutputAsset | undefined;
      if (!idx) return;
      const template = String(idx.source);
      const used = new Set<string>();
      for (const l of LANGS) {
        const html = inlineCss(renderPage(template, l.code, o), bundle, o.base, used);
        const fileName = l.path ? `${l.path}index.html` : 'index.html';
        if (fileName === 'index.html') idx.source = html;
        else this.emitFile({ type: 'asset', fileName, source: html });
        this.emitFile({ type: 'asset', fileName: `manifest-${l.code}.webmanifest`, source: JSON.stringify(manifest(l, DICTS[l.code], o), null, 2) });
      }
      const notFound = inlineCss(renderPage(template, 'ja', o), bundle, o.base, used)
        .replace('<meta name="robots" content="index, follow, max-image-preview:large">', '<meta name="robots" content="noindex">')
        .replace(/<link rel="(canonical|alternate)"[^>]*>\n?/g, '')
        .replace(/<meta property="og:url"[^>]*>\n?/g, '');
      this.emitFile({ type: 'asset', fileName: '404.html', source: notFound });
      // The CSS file is kept: lazily loaded chunks may still reference it through Vite's preload helper.
      void used;
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemap(o) });
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robots(o) });
      this.emitFile({ type: 'asset', fileName: 'llms.txt', source: llms(o, false) });
      this.emitFile({ type: 'asset', fileName: 'ard.json', source: JSON.stringify(ard(o), null, 2) });
      this.emitFile({ type: 'asset', fileName: 'skill.md', source: skill(o) });
      this.emitFile({ type: 'asset', fileName: 'llms-full.txt', source: llms(o, true) });
    },
  };
}
