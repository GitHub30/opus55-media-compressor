// Generates favicons, PWA icons and localized OGP images with headless Chromium (Playwright).
// Usage: node scripts/gen-assets.mjs   (outputs into ./public)
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Playwright is resolved from the project or a global install (NODE_PATH)
const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
mkdirSync(join(pub, 'icons'), { recursive: true });
mkdirSync(join(pub, 'og'), { recursive: true });

const logo = (size, pad = 0, bleed = false) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="${size}" height="${size}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#ec4899"/></linearGradient></defs>
  ${bleed ? '<rect width="48" height="48" fill="url(#g)"/>' : `<rect x="${2 + pad}" y="${2 + pad}" width="${44 - pad * 2}" height="${44 - pad * 2}" rx="${12 - pad / 3}" fill="url(#g)"/>`}
  <g transform="translate(24 24) scale(${bleed ? 0.72 : 1}) translate(-24 -24)">
    <path d="M14 17h20M14 24h14M14 31h8" stroke="#fff" stroke-width="4" stroke-linecap="round"/>
    <path d="M31 27l5 5-5 5" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
</svg>`;

writeFileSync(join(pub, 'favicon.svg'), logo(48).trim() + '\n');

const OG = {
  ja: { title: '動画・画像を、上限ギリギリまで高画質に圧縮', sub: '動画→GIF・MOV→MP4・WebP→PNG。ブラウザ内で完結、ファイルは送信されません。', meter: '上限まで' },
  en: { title: 'Compress videos & images right up to the size limit', sub: 'Video → GIF · MOV → MP4 · WebP → PNG. 100% in your browser — nothing is uploaded.', meter: 'of the limit' },
  zh: { title: '把视频和图片压缩到恰好不超过上限，并保持最高画质', sub: '视频→GIF · MOV→MP4 · WebP→PNG。完全在浏览器内处理，文件不会上传。', meter: '贴近上限' },
  ko: { title: '동영상과 이미지를 한도에 딱 맞게 최고 화질로 압축', sub: '동영상→GIF · MOV→MP4 · WebP→PNG. 브라우저에서 처리, 파일은 전송되지 않습니다.', meter: '한도까지' },
  vi: { title: 'Nén video và ảnh sát giới hạn với chất lượng cao nhất', sub: 'Video → GIF · MOV → MP4 · WebP → PNG. Xử lý trong trình duyệt — không tải tệp lên.', meter: 'giới hạn' },
};
const FONT = {
  ja: "'Inter', 'IPAGothic', sans-serif",
  en: "'Inter', sans-serif",
  zh: "'Inter', 'WenQuanYi Zen Hei', sans-serif",
  ko: "'Inter', 'WenQuanYi Zen Hei', sans-serif",
  vi: "'Inter', sans-serif",
};

const ogHtml = (lang) => `<!doctype html><html lang="${lang}"><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;overflow:hidden;font-family:${FONT[lang]};color:#eef0fb;
background:radial-gradient(700px 420px at 0% 0%,rgba(99,102,241,.55),transparent 70%),radial-gradient(640px 420px at 100% 100%,rgba(236,72,153,.45),transparent 70%),#0b0f1a}
.wrap{position:absolute;inset:56px 64px;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:18px;font-weight:800;font-size:40px;letter-spacing:-.01em}
h1{margin-top:40px;font-size:${lang === 'vi' || lang === 'en' ? 58 : 60}px;line-height:1.18;font-weight:800;letter-spacing:-.015em;max-width:760px}
p{margin-top:22px;font-size:26px;line-height:1.45;color:#c6cae0;max-width:740px}
.meter{position:absolute;right:0;top:118px;width:300px;padding:26px;border-radius:28px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.16)}
.meter b{display:block;font:800 54px/1 Inter,sans-serif;letter-spacing:-.02em}
.meter small{display:block;margin-top:8px;font-size:22px;color:#c6cae0}
.bar{margin-top:22px;height:18px;border-radius:99px;background:rgba(255,255,255,.12);overflow:hidden}
.bar i{display:block;height:100%;width:99.6%;background:linear-gradient(90deg,#6366f1,#ec4899);border-radius:99px}
.lim{display:flex;justify-content:space-between;margin-top:10px;font:600 20px Inter,sans-serif;color:#c6cae0}
.foot{margin-top:auto;display:flex;gap:12px;flex-wrap:wrap}
.foot span{font:600 21px Inter,sans-serif;padding:9px 16px;border-radius:99px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14)}
</style><body><div class="wrap">
<div class="brand">${logo(72)}FitSize</div>
<h1>${OG[lang].title}</h1>
<p>${OG[lang].sub}</p>
<div class="meter"><b>9.98 MB</b><small>99.8% ${OG[lang].meter}</small><div class="bar"><i></i></div><div class="lim"><span>0</span><span>10 MB</span></div></div>
<div class="foot"><span>GitHub</span><span>GitLab</span><span>Qiita</span><span>Zenn</span><span>note</span><span>Redmine</span><span>Hatena</span><span>WebAssembly</span></div>
</div></body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function shot(html, w, h, file) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  writeFileSync(file, await page.screenshot({ type: 'png', omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } }));
}
const iconPage = (svg, s) => `<!doctype html><style>*{margin:0}body{width:${s}px;height:${s}px;background:transparent}svg{display:block}</style>${svg}`;

await shot(iconPage(logo(32), 32), 32, 32, join(pub, 'favicon-32.png'));
await shot(iconPage(logo(192), 192), 192, 192, join(pub, 'icons/icon-192.png'));
await shot(iconPage(logo(512), 512), 512, 512, join(pub, 'icons/icon-512.png'));
await shot(iconPage(logo(512, 0, true), 512), 512, 512, join(pub, 'icons/maskable-512.png'));
// apple-touch-icon must be opaque
await shot(`<!doctype html><style>*{margin:0}body{width:180px;height:180px;background:#4f46e5}</style>${logo(180, 0, true)}`, 180, 180, join(pub, 'apple-touch-icon.png'));
for (const lang of Object.keys(OG)) await shot(ogHtml(lang), 1200, 630, join(pub, `og/og-${lang}.png`));

await browser.close();
console.log('assets generated');
