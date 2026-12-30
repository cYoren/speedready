// Cache everything on first visit so the app works with no connection afterwards. The cache name is
// derived from the content of web/ by tools/stamp_sw.py; a test fails if it is stale. A new worker
// waits until old tabs close, precaches the whole new cache first, and only then removes old caches,
// so an update never serves a mix of old and new files.
const CACHE='speedready-f53d80d75e76';
const ASSETS=['./','index.html','bundle.json','manifest.webmanifest','icon.svg','icon-180.png','icon-512.png','gender.js','textclean.js','wakelock.js','reading.js','epub.js','catalog.js','posthog.js','languages.json','genders-de.json.gz'];
// The dictionary and starter book are named in bundle.json, so this build caches whichever
// language pair it ships without the filenames being written here twice.
async function precache(){
  const c=await caches.open(CACHE);
  try{
    await c.addAll(ASSETS);
    const b=await (await c.match('bundle.json')).json();
    for(const url of [b.dict,b.starter].filter(Boolean)){
      let r=await fetch(url,{cache:'reload'});
      if(!r.ok&&url.endsWith('.gz')&&(r.status===404||r.status===0)){
        // Android's packager unpacks .json.gz assets into .json: cache that name instead
        const plain=url.slice(0,-3);
        const r2=await fetch(plain,{cache:'reload'});
        if(r2.ok){await c.put(plain,r2.clone());r=r2}
      }
      if(!r.ok)throw new Error('precache failed: '+url);
      await c.put(url,r);
    }
  }catch(e){
    await caches.delete(CACHE);
    throw e;
  }
}
self.addEventListener('install',e=>{
  e.waitUntil(precache());   // wait: old tabs keep their old cache until they close
});
self.addEventListener('activate',e=>{
  e.waitUntil((async()=>{
    const ks=await caches.keys();
    await Promise.all(ks.filter(k=>k.startsWith('speedready-')&&k!==CACHE).map(k=>caches.delete(k)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch',e=>{
  if(new URL(e.request.url).pathname.startsWith('/api/'))return;
  if(e.request.method!=='GET'||new URL(e.request.url).origin!==location.origin)return;   // other sites (the dictionary host): the browser's own fetch, failures and all
  e.respondWith((async()=>{
    let c=null;
    try{c=await caches.open(CACHE)}catch{}
    if(c)try{const hit=await c.match(e.request,{ignoreSearch:true});if(hit)return hit}catch{}
    try{
      const res=await fetch(e.request);
      if(res.status===200&&new URL(e.request.url).origin===location.origin&&c){
        try{await c.put(e.request,res.clone())}catch{}   // a full or denied cache must not break the page response
      }
      return res;
    }catch{
      if(c&&e.request.mode==='navigate')try{const index=await c.match('index.html');if(index)return index}catch{}
      return Response.error();
    }
  })());
});
