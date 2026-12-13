// Alte Adresse: alten Offline-Speicher der App leeren, damit immer die Umzugsseite geladen wird
self.addEventListener('install',e=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(ks=>Promise.all(ks.map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
