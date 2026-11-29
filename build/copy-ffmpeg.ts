/** Serves / emits the single-threaded ffmpeg.wasm core under `${base}ffmpeg/` (loaded only on demand). */
import type { Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILES = ['ffmpeg-core.js', 'ffmpeg-core.wasm'];

export function copyFfmpeg(base: string): Plugin {
  let root = process.cwd();
  const coreDir = () => join(root, 'node_modules', '@ffmpeg', 'core', 'dist', 'esm');
  return {
    name: 'fitsize-copy-ffmpeg',
    configResolved(c) { root = c.root; },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = FILES.find((x) => req.url?.startsWith(`${base}ffmpeg/${x}`));
        if (!f) return next();
        res.setHeader('Content-Type', f.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        res.end(readFileSync(join(coreDir(), f)));
      });
    },
    generateBundle() {
      for (const f of FILES) this.emitFile({ type: 'asset', fileName: `ffmpeg/${f}`, source: readFileSync(join(coreDir(), f)) });
    },
  };
}
