import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { htmlI18n } from './build/html-i18n';
import { copyFfmpeg } from './build/copy-ffmpeg';
import { readFileSync } from 'node:fs';

const base = process.env.BASE_PATH ?? '/opus55-media-compressor/';
const site = process.env.SITE_URL ?? `https://github30.github.io${base}`;
const ffmpegCoreVersion = (JSON.parse(readFileSync('node_modules/@ffmpeg/core/package.json', 'utf8')) as { version: string }).version;

export default defineConfig({
  base,
  build: {
    target: 'es2022',
    sourcemap: true,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4096,
    modulePreload: { polyfill: false },
  },
  worker: { format: 'es' },
  define: { __FFMPEG_CORE_VERSION__: JSON.stringify(ffmpegCoreVersion) },
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util', '@jsquash/jpeg', '@jsquash/webp', '@jsquash/avif', '@jsquash/oxipng', '@mediabunny/aac-encoder'],
  },
  plugins: [
    htmlI18n({ base, site }),
    copyFfmpeg(base),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: false,
      manifest: false,
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,wasm,png,svg,webmanifest,ico}'],
        globIgnores: ['ffmpeg/**', '**/*.map', 'og/**', 'article/**', '404.html', 'assets/avif_enc*', 'assets/mediabunny-aac-encoder*'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
      },
      devOptions: { enabled: false },
    }),
  ],
});
