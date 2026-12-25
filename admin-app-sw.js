// Offline shell only. Authentication, API requests, photos, and CRM data are never cached.
const VERSION="jm-cattle-admin-shell-v15";
const SHELL=["/admin-app.html","/admin-app.webmanifest","/jm-cattle-touch-v4.png","/jm-cattle-icon-v4-192.png","/jm-cattle-icon-v4-512.png","/apple-touch-icon.png","/jm-brand-mark.webp","/jm-brand-wordmark.webp"];
self.addEventListener("install",event=>event.waitUntil(caches.open(VERSION).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith("jm-cattle-admin-shell-")&&k!==VERSION).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",event=>{
 const url=new URL(event.request.url);
 if(event.request.method!=="GET"||url.origin!==self.location.origin||!SHELL.includes(url.pathname))return;
 event.respondWith(fetch(event.request,{cache:"no-cache"}).then(response=>{if(response.ok){const copy=response.clone();caches.open(VERSION).then(cache=>cache.put(url.pathname,copy));}return response;}).catch(()=>caches.match(url.pathname).then(cached=>cached||new Response("Reconnect to the internet to use cattle admin.",{status:503,headers:{"Content-Type":"text/plain"}}))));
});
