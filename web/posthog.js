// Speedready usage analytics, sent to PostHog (PostHog, Inc., USA) as plain HTTP batches.
//
// What leaves the device: event names plus small numbers and enums (reading speed bucket, minutes
// bucket, book format, dictionary pair, interface language, app version). It never carries a book
// title, a file name, read text, a looked-up word, a URL, or anything typed.
//
// Three off switches:
//   1. reset the project API key in PostHog: every installed build is rejected, no release needed;
//   2. set KEY to '' below and ship;
//   3. delete this file and its call sites.
// The Settings switch ("Share anonymous usage data") is on by default. Turning it off sends no
// event at all and deletes the anonymous id; turning it on again creates a new id. A choice that
// cannot be read counts as off, not as never chosen. The desktop reader (speedready.py) has its
// own sender in posthog.py; this file covers the website, Android and iOS, which all run this page.
const PostHog=(function(){
  const KEY='phc_xiF5C5q2NPD6oMh5A2VdUWT7UULDUW8SCGTKZVM7i7mm';
  const HOST='https://us.i.posthog.com/batch/';
  const VERSION='1.0.11';                    // the reader build: Android's versionName, the iOS bundle version
  const OPT_KEY='sr:analytics', ID_KEY='sr:anon';
  const BLOCKED=/(email|name|token|password|secret|message|text|query|prompt|content|transcript|note|title|file|path|url|book|sentence)/i;

  function uuid(){
    try{if(crypto&&crypto.randomUUID)return crypto.randomUUID()}catch(e){}
    return 'anon-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
  }
  function platform(){
    if(typeof window==='undefined')return 'web';
    if(window.AndroidShell)return 'android';
    if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.scanFolder)return 'ios';
    return 'web';
  }
  function locale(){
    try{return document.documentElement.lang||'en'}catch(e){return 'en'}
  }
  // The Chrome, Firefox and Safari extensions ship a copy of this page; they stay out of analytics.
  function inExtension(){
    try{return /-extension:$/.test(location.protocol)}catch(e){return false}
  }
  function clean(props){
    const out={};
    for(const k of Object.keys(props||{})){
      if(BLOCKED.test(k))continue;                          // belt and braces: nothing free-form is ever sent
      const v=props[k];
      if(v===null||v===undefined||typeof v==='object')continue;
      out[k]=v;
    }
    return out;
  }

  // opts: {key, store:{read,write,remove}, send(batch)} - the defaults are the browser ones; the test builds its own.
  function create(opts){
    opts=opts||{};
    const key=opts.key===undefined?KEY:opts.key;
    // A write the storage refused stays in `mem`, and that copy wins: a switch that could not be saved still
    // takes effect now instead of leaving analytics on for the rest of the visit. GONE remembers a deletion
    // that storage refused, so an old anonymous id can never be read back in this visit.
    const GONE=Symbol('gone');
    const custom=!!opts.store,mem={},
      pageEpoch=(()=>{try{return localStorage.getItem('sr:epoch')||null}catch(e){return null}})(),
      allowed=()=>{try{return localStorage.getItem('sr:wipe')===null&&(localStorage.getItem('sr:epoch')||null)===pageEpoch}catch(e){return false}},
      base=opts.store||{
        read:k=>{try{return localStorage.getItem(k)}catch(e){throw e}},
        write:(k,v)=>{if(!allowed())throw new Error('blocked');localStorage.setItem(k,v)},
        remove:k=>{if(!allowed())throw new Error('blocked');localStorage.removeItem(k)}
      };
    const readRaw=k=>{
      if(k in mem)return {ok:true,v:mem[k]===GONE?null:mem[k]};
      try{return {ok:true,v:base.read(k)}}catch(e){return {ok:false,v:null}}
    };
    const wr=(k,v)=>{try{base.write(k,v);delete mem[k];return true}catch(e){mem[k]=v;return false}};
    const del=k=>{
      try{
        if(base.remove)base.remove(k);
        else if(base.write)base.write(k,null);
        delete mem[k];return true;
      }catch(e){mem[k]=GONE;return false}
    };
    const post=opts.send||function(batch){
      try{
        fetch(HOST,{method:'POST',headers:{'Content-Type':'application/json'},
                    body:JSON.stringify({api_key:key,batch}),keepalive:true}).catch(()=>{});
      }catch(e){/* never let analytics break reading */}
    };
    const choice=()=>{
      const r=readRaw(OPT_KEY);
      if(!r.ok)return 'unreadable';
      if(r.v===null||r.v===undefined)return 'missing';
      if(r.v==='false')return 'off';
      if(r.v==='true')return 'on';
      return 'unreadable';
    };
    const id=()=>{
      const r=readRaw(ID_KEY);
      if(r.ok&&r.v){return r.v}
      const v=uuid();wr(ID_KEY,v);return v;
    };
    const deleteId=()=>del(ID_KEY);
    const event=(name)=>{
      const props={app:'speedready',platform:platform(),app_version:VERSION,locale:locale(),$process_person_profile:false};
      return {event:name,distinct_id:id(),timestamp:new Date().toISOString(),uuid:uuid(),properties:props};
    };
    const on=()=>!!key&&!inExtension()&&(custom||allowed())&&(choice()==='on'||choice()==='missing');
    const optedOut=()=>{const c=choice();return c==='off'||c==='unreadable'};
    // While off, any id left from an older version is removed on the next visit; never mint one.
    if(key&&!inExtension()&&!on())deleteId();
    return {
      on,optedOut,choice,
      track(name,props){
        if(!on())return;
        const e=event(name);Object.assign(e.properties,clean(props));
        post([e]);
      },
      // Turning off sends nothing at all, not even a last event, and deletes the anonymous id.
      // Turning on deletes any old id so the next event starts a new anonymous reader.
      setOptOut(off){
        if(off){
          const wrOk=wr(OPT_KEY,'false');
          const delOk=deleteId();
          return wrOk&&delOk;
        }
        const wrOk=wr(OPT_KEY,'true');
        const delOk=deleteId();   // on again means a new id
        return wrOk&&delOk;
      },
      optOut(){return this.setOptOut(true)},
      clearIdentity(){return deleteId()}
    };
  }
  const api=create();api.create=create;   // the test builds its own copies; the page uses this one
  return api;
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PostHog;
