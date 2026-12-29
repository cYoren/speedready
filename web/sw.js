// Cache everything on first visit so the app works with no connection afterwards.
const CACHE='speedready-v13';   // bump on every release: the cache is served first, so a new name is what makes clients update
const ASSETS=['./','index.html','bundle.json','manifest.webmanifest','icon.svg','icon-180.png','icon-512.png','gender.js','textclean.js','wakelock.js','reading.js','epub.js','catalog.js','posthog.js','languages.json','genders-de.json.gz'];
// The dictionary and starter book are named in bundle.json, so this build caches whichever
// language pair it ships without the filenames being written here twice.
async function precache(){
  const c=await caches.open(CACHE);
  await c.addAll(ASSETS);
  try{
    const b=await fetch('bundle.json').then(r=>r.json());
    for(const url of [b.dict,b.starter].filter(Boolean)){
      try{await c.add(url)}
      catch(e){
        // Android's packager unpacks .json.gz assets into .json: cache that name instead, and keep going
        if(url.endsWith('.gz'))await c.add(url.slice(0,-3)).catch(()=>{});
      }
    }
  }catch(e){/* offline on first load: the fetch handler caches them on first use instead */}
}
self.addEventListener('install',e=>{
  e.waitUntil(precache().then(()=>self.skipWaiting()));
});
self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',e=>{
  if(new URL(e.request.url).pathname.startsWith('/api/'))return;
  if(e.request.method!=='GET'||new URL(e.request.url).origin!==location.origin)return;   // other sites (the dictionary host): the browser's own fetch, failures and all
  e.respondWith(caches.match(e.request,{ignoreSearch:true}).then(hit=>hit||fetch(e.request).then(res=>{
    if(res.ok&&new URL(e.request.url).origin===location.origin){const copy=res.clone();caches.open(CACHE).then(c=>c.put(e.request,copy))}
    return res;
  }).catch(()=>e.request.mode==='navigate'?caches.match('index.html'):Response.error())));   // only a page load falls back to the app
});
