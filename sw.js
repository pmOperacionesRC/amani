// Service worker: guarda la app en el teléfono para que abra sin señal o con señal débil.
const CACHE = 'amani-v2.0';
const ARCHIVOS = ['./', './index.html', './sup.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // la API de Google no se toca
  const red = fetch(e.request).then(r => {
    if (r.ok) { const copia = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copia)); }
    return r;
  });
  const guardada = () => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./index.html'));
  // Red primero para recibir actualizaciones; si tarda más de 3 s o falla, abre lo guardado.
  e.respondWith(new Promise(resolve => {
    let listo = false;
    const usarGuardada = () => { if (listo) return; guardada().then(r => { if (r && !listo) { listo = true; resolve(r); } }); };
    const t = setTimeout(usarGuardada, 3000);
    red.then(r => { if (!listo) { listo = true; clearTimeout(t); resolve(r); } })
       .catch(() => { clearTimeout(t); if (!listo) guardada().then(r => { listo = true; resolve(r || Response.error()); }); });
  }));
});
