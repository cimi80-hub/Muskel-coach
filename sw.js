const CACHE='muskel-coach-v127';
const CORE=['./','index.html','manifest.webmanifest','icon-180.png','icon-192.png','icon-512.png','ernaehrung.html','food-engine.js','coach-anatomy.js','datenschutz.html','umzug.js','fonts/inter.woff','fonts/oswald.woff'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE&&k.startsWith('muskel-coach-')).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET') return;
  const url=new URL(e.request.url);
  if(url.origin===location.origin&&/\/foodscan\/models\//.test(url.pathname)) return; // KI-Modell: eigener Cache, nicht doppelt speichern
  if(url.origin===location.origin){
    // Netz zuerst (Updates), sonst Cache (offline)
    e.respondWith(fetch(e.request,{cache:'no-cache'}).then(r=>{if(!/[?&](verify|reset)=/.test(url.search)){const c=r.clone(); caches.open(CACHE).then(x=>x.put(e.request,c));} return r;}).catch(()=>caches.match(e.request).then(r=>r||caches.match('index.html'))));
  } else if(url.hostname.includes('fonts.g')){
    e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request).then(res=>{const c=res.clone(); caches.open(CACHE).then(x=>x.put(e.request,c)); return res;})));
  }
});
