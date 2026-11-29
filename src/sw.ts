/// <reference lib="webworker" />
import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> };

const scope = self.registration.scope;

// Web Share Target: stash shared files, then open the app which picks them up.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || !url.pathname.endsWith('/share-target')) return;
  event.respondWith((async () => {
    try {
      const form = await event.request.formData();
      const files = form.getAll('media').filter((f): f is File => f instanceof File);
      const cache = await caches.open('share-target');
      await Promise.all(files.map((f, i) => cache.put(
        new Request(`${scope}__shared/${Date.now()}-${i}`),
        new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-type': f.type, 'x-name': encodeURIComponent(f.name) } }),
      )));
    } catch { /* ignore */ }
    return Response.redirect(`${url.origin}${url.pathname.replace(/share-target$/, '')}?share-target=1`, 303);
  })());
});

self.addEventListener('message', (e) => {
  if ((e.data as { type?: string } | null)?.type === 'SKIP_WAITING') void self.skipWaiting();
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST, { ignoreURLParametersMatching: [/.*/], directoryIndex: 'index.html' });

// The ffmpeg.wasm core (~31 MB) is cached only once it is actually needed.
registerRoute(
  ({ url }) => url.pathname.includes('/ffmpeg/ffmpeg-core'),
  new CacheFirst({ cacheName: 'ffmpeg-core', plugins: [new ExpirationPlugin({ maxEntries: 4 })] }),
);

// Rarely used, large codecs (AVIF encoder, wasm AAC encoder) are cached on first use. File names are hashed.
registerRoute(
  ({ url }) => url.pathname.includes('/assets/'),
  new CacheFirst({ cacheName: 'assets', plugins: [new ExpirationPlugin({ maxEntries: 60 })] }),
);
