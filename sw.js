// Mode hors ligne : l'app et le pack sont mis en cache au premier lancement.
// (Les modèles d'IA sont mis en cache séparément par transformers.js.)
const CACHE = 'audioguide-v2';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'worker.js', 'qr.html', 'manifest.json', 'packs/paris/pack.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Les modèles (centaines de Mo) sont gérés par le cache de transformers.js, pas ici.
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/models/')) return;
  // Réseau d'abord (pour voir les mises à jour), cache si hors ligne.
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
