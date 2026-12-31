// The service worker: makes NotedEh open without a connection. It keeps the app itself, and hands out files that
// web/src/offline put on this device. It never keeps an answer of the server by itself.
// scripts/worker.ts puts VERSION and FILES in front of this.
/* global VERSION, FILES */
const APP = `noteit-app-${VERSION}`;
const PAGE_FILES = 'noteit-files';
const PATIENCE_MS = 4000;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP);
    // What did not change since the last version is not fetched again.
    await Promise.all(FILES.map(async (file) => {
      const known = file.startsWith('/assets/') && await caches.match(file);
      if (known) await cache.put(file, known); else await cache.add(new Request(file, { cache: 'reload' }));
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('noteit-app-') && name !== APP) await caches.delete(name);
    await self.clients.claim();
  })());
});

const fromApp = async (path) => (await caches.open(APP)).match(path);
/** The server, unless it takes too long or is not there. */
async function network(request, fallback, patience) {
  const waiting = fetch(request);
  try {
    const answer = await (patience ? Promise.race([waiting, new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('slow')), patience); })]) : waiting);
    if (answer.status < 502 || answer.status > 504) return answer;
    return await fallback() ?? answer;
  } catch {
    const kept = await fallback();
    return kept ?? waiting;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/files/')) {
    // The server decides each time whether someone may have a file. The copy is only for when it cannot be asked.
    event.respondWith(network(request, async () => (await caches.open(PAGE_FILES)).match(`/files/${url.pathname.split('/')[2]}`)));
  } else if (url.pathname.startsWith('/assets/')) {
    // Their names change with what is in them.
    event.respondWith((async () => {
      const kept = await fromApp(url.pathname);
      if (kept) return kept;
      const answer = await fetch(request);
      if (answer.ok) { const copy = answer.clone(); event.waitUntil(caches.open(APP).then((cache) => cache.put(url.pathname, copy))); }
      return answer;
    })());
  } else if (request.mode === 'navigate') event.respondWith(network(request, () => fromApp('/index.html'), PATIENCE_MS));
  else if (FILES.includes(url.pathname)) event.respondWith(network(request, () => fromApp(url.pathname)));
});
