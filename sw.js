/* ============================================================
   TURNO - service worker
   Vdaka nemu sa appka otvori aj bez signalu a da sa nainstalovat.

   DOLEZITE pri testovani:
   Kod (index.html, lang.js) sa berie VZDY najprv zo siete a cache je
   len zalozna pre offline. Keby to bolo naopak, po oprave chyby by
   ludia este dlho videli staru pokazenu verziu - a to by cele
   testovanie znemoznilo.

   Obrazky a fonty sa beru z cache, tie sa nemenia.
   ============================================================ */

/* Pri kazdom nasadeni zmen VERSION (stara cache sa zmaze). Kod sa aj tak
   berie zo siete a obchadza HTTP cache prehliadaca (cache:'no-cache'),
   takze nova verzia sa prejavi hned pri dalsom otvoreni appky. */
const VERSION = 'turno-2026-12-08a';
const SHELL = [
  './', './index.html', './lang.js', './manifest.json',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION)
      .then(c => c.addAll(SHELL).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (err) { return; }

  // Databaza nikdy z cache - vzdy zive data
  if (url.hostname.includes('supabase')) return;

  const sameOrigin = url.origin === location.origin;
  const isCode = req.mode === 'navigate' ||
                 /\.(html|js|json)$/.test(url.pathname) ||
                 url.pathname.endsWith('/');

  if (sameOrigin && isCode) {
    // SIET NAJPRV - po nasadeni opravy ju clovek dostane hned
    e.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then(c => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() =>
          caches.match(req).then(hit => hit || caches.match('./index.html'))
        )
    );
    return;
  }

  // Kniznice z CDN (supabase-js, leaflet) a Google fonty: siet najprv, cache ako zaloha,
  // aby sa appka otvorila aj offline po vyprsani HTTP cache prehliadaca.
  const cdnLib = (url.hostname === 'cdn.jsdelivr.net' && url.pathname.startsWith('/npm/@supabase/')) ||
                 (url.hostname === 'unpkg.com' && url.pathname.startsWith('/leaflet@')) ||
                 url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (cdnLib) {
    e.respondWith(
      fetch(req)
        .then(res => {
          if (res && (res.ok || res.type === 'opaque')) {
            const copy = res.clone();
            caches.open(VERSION).then(c => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Obrazky, fonty a ostatne - cache najprv, je to rychlejsie
  e.respondWith(
    caches.match(req).then(hit =>
      hit || fetch(req).then(res => {
        if (res && res.ok && sameOrigin) {
          const copy = res.clone();
          caches.open(VERSION).then(c => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => hit)
    )
  );
});
