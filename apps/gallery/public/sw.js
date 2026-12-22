/* Frameline gallery service worker (hand-written, no build step).
 * - App shell: cached on install; navigations are network-first and fall back to the cached shell offline.
 * - Built assets (/assets/*, hashed): cache-first.
 * - Photo renditions and fonts: cache-first with a size cap, so photos a guest has viewed open offline.
 * Bump VERSION to drop old caches. Registered only in production builds (src/lib/pwa.ts).
 */
const VERSION = 'v2'
const SHELL = `fl-shell-${VERSION}`
const ASSETS = `fl-assets-${VERSION}`
const PHOTOS = `fl-photos-${VERSION}`
const PHOTO_LIMIT = 300
const SHELL_URLS = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg', '/favicon.svg', '/icon-192.png', '/icon-512.png']

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_URLS)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => ![SHELL, ASSETS, PHOTOS].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

async function trim(cacheName, max) {
  const c = await caches.open(cacheName)
  const keys = await c.keys()
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i])
}

async function cacheFirst(req, cacheName, max) {
  const c = await caches.open(cacheName)
  const hit = await c.match(req)
  if (hit) return hit
  const res = await fetch(req)
  // After a new release an old file's address answers with the page itself: keeping that as a script broke the app.
  const html = (res.headers.get('content-type') || '').includes('text/html')
  if (res.ok && !html) {
    await c.put(req, res.clone()).catch(() => {}) // full disk: still show it
    if (max) trim(cacheName, max)
  }
  return res
}

/**
 * Photos are asked for with CORS, so what is kept is known to be a real photo (an opaque answer may be an error page)
 * and a download can draw it. Servers that don't allow it (a studio's own site) are shown but not kept.
 */
async function photo(req) {
  const c = await caches.open(PHOTOS)
  const hit = await c.match(req.url)
  if (hit) return hit
  const res = await fetch(req.url, { mode: 'cors', credentials: 'omit' }).catch(() => null)
  if (!res) return fetch(req)
  if (res.ok && (res.headers.get('content-type') || '').startsWith('image/')) {
    const copy = res.clone()
    c.put(req.url, copy).then(() => trim(PHOTOS, PHOTO_LIMIT)).catch(() => {})
  }
  return res
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put('/index.html', copy)).catch(() => {}) } return res })
        .catch(() => caches.match('/index.html').then((r) => r || caches.match('/'))),
    )
    return
  }
  if (url.origin === location.origin && url.pathname.startsWith('/assets/')) {
    e.respondWith(cacheFirst(req, ASSETS))
    return
  }
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(cacheFirst(req, ASSETS))
    return
  }
  if (req.destination === 'image') {
    e.respondWith(photo(req))
  }
})

self.addEventListener('message', (e) => {
  if (e.data === 'skip-waiting') self.skipWaiting()
})
