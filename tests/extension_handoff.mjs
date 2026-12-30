// Real Chromium extension checks with a temporary profile: handoff expiry and confirmation, CSP fallback,
// error screen with a way out, Save to library carrying state, and popup preference write failures.
// Build first: python3 tools/build_chrome.py
//   CHROMIUM=/path/to/chrome node tests/extension_handoff.mjs
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const dist=resolve(dirname(fileURLToPath(import.meta.url)),'..','dist','chrome');
const work=await mkdtemp(resolve(tmpdir(),'speedready-handoff-')),ext=resolve(work,'ext');
await cp(dist,ext,{recursive:true});
const manifest=JSON.parse(await readFile(resolve(ext,'manifest.json'),'utf8'));
await writeFile(resolve(ext,'manifest.json'),JSON.stringify({...manifest,host_permissions:['<all_urls>']}));
// A slow start: the reader in the page asks for its text only after three seconds.
const bridge=await readFile(resolve(ext,'app/bridge.js'),'utf8'),begin='  async function start() {\n';
assert.ok(bridge.includes(begin));
await writeFile(resolve(ext,'app/bridge.js'),bridge.replace(begin,begin+"    if(hash.get('embed'))await new Promise(r=>setTimeout(r,3000));\n"));
const id=[...createHash('sha256').update(ext).digest('hex').slice(0,32)].map(c=>String.fromCharCode(97+parseInt(c,16))).join('');
const article=`<!doctype html><meta charset="utf-8"><title>Handoff article</title><article><h1>Handoff title</h1>${'<p>Paragraph one has enough words to read and hand over cleanly. '.repeat(20)}</p><p id="p2">Second paragraph for selection text with enough words here. ${'More words follow in this paragraph for selection. '.repeat(10)}</p></article>`;
const blocked=`<!doctype html><meta charset="utf-8"><title>Blocked overlay</title><script>
new MutationObserver(()=>{const f=document.getElementById('speedready-frame');if(f){clearTimeout(f.dataset.t);f.remove()}}).observe(document.documentElement,{childList:true,subtree:true});
</script><article><h1>Blocked title</h1>${'<p>This page removes any overlay so the extension has to fall back to a tab of its own. '.repeat(20)}</p></article>`;
const server=createServer((req,res)=>{
  res.setHeader('Content-Type','text/html');
  if(req.url==='/blocked.html')return res.end(blocked);
  res.end(article);
});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
const base=`http://127.0.0.1:${server.address().port}`;
const browser=spawn(process.env.CHROMIUM||'chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--remote-debugging-port=0','--user-data-dir='+resolve(work,'profile'),'--disable-extensions-except='+ext,'--load-extension='+ext,'about:blank'],{stdio:['ignore','ignore','pipe']});
let ws;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
try{
  const endpoint=await new Promise((ok,no)=>{let log='';const t=setTimeout(()=>no(Error('Chromium startup timed out')),15000);
    browser.stderr.on('data',b=>{log+=b;const m=log.match(/DevTools listening on (ws:\/\/\S+)/);if(m){clearTimeout(t);ok(m[1])}});browser.on('error',no)});
  ws=new WebSocket(endpoint);await new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=no});
  let seq=0;const pending=new Map(),errors=[];
  ws.onmessage=e=>{const m=JSON.parse(e.data);
    if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}
    else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)};
  const call=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const i=++seq;pending.set(i,{resolve,reject});ws.send(JSON.stringify({id:i,method,params,sessionId}))});
  const evaluate=async(session,expression)=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},session);
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
  const until=async(what,fn)=>{for(let i=0;i<300;i++){const v=await fn().catch(()=>null);if(v)return v;await sleep(100)}throw Error('Timed out: '+what+' '+errors.join('\n'))};
  const attach=async id=>{const {sessionId}=await call('Target.attachToTarget',{targetId:id,flatten:true});await call('Runtime.enable',{},sessionId);await call('Page.enable',{},sessionId).catch(()=>{});return sessionId};
  const targets=async()=> (await call('Target.getTargets')).targetInfos;
  const target=(type,prefix)=>until(`${type} ${prefix}`,async()=>(await targets()).find(t=>t.type===type&&t.url.startsWith(prefix)&&!t.attached));
  const open=async url=>attach((await call('Target.createTarget',{url})).targetId);
  const reader=async s=>until('reader',()=>evaluate(s,"S.book && document.getElementById('splash').classList.contains('hidden') && S.book.words.length>0"));
  const checks=[];

  const worker=await attach((await target('service_worker',`chrome-extension://${id}/`)).targetId);

  // 1. Handoff protocol: expiry, cleanup, consumed only after confirmation, one owner at a time.
  const proto=await evaluate(worker,`(async()=>{
    const t=await hand({text:'claim me'});
    const key='sr:'+t, got=await chrome.storage.session.get(key), item=got[key];
    const hasExpiry=!!item&&item.exp>Date.now()+240000;
    const c1=await claimHandoff(t,'owner1');
    const still=(await chrome.storage.session.get(key))[key]!=null;
    const c2=await claimHandoff(t,'owner2');
    const failed=await failHandoff(t,'owner1');
    const stillAfterFail=(await chrome.storage.session.get(key))[key]!=null;
    const c3=await claimHandoff(t,'owner3');
    const conf=await confirmHandoff(t,'owner3');
    const gone=(await chrome.storage.session.get(key))[key]==null;
    const c4=await claimHandoff(t,'owner4');
    const t2=await hand({text:'expire me'});
    const k2='sr:'+t2, it2=(await chrome.storage.session.get(k2))[k2];it2.exp=Date.now()-1;
    await chrome.storage.session.set({[k2]:it2});
    const exp=await claimHandoff(t2,'owner');
    const expGone=(await chrome.storage.session.get(k2))[k2]==null;
    const t3=await hand({text:'sweep me'});const k3='sr:'+t3,it3=(await chrome.storage.session.get(k3))[k3];it3.exp=Date.now()-1;
    await chrome.storage.session.set({[k3]:it3});await sweep();const swept=(await chrome.storage.session.get(k3))[k3]==null;
    const t4=await hand({text:'race me'});
    const both=await Promise.all([serial(()=>claimHandoff(t4,'racer1')),serial(()=>claimHandoff(t4,'racer2'))]);
    const raceOk=both.filter(x=>x&&x.ok).length;
    await chrome.storage.session.remove(['sr:'+t4,'sr:claim:'+t4]);
    return {hasExpiry,claimed:c1.ok,still,other:c2,stillAfterFail,again:c3.ok,confirmed:conf.ok,gone,afterConfirm:c4,expired:exp,expGone,swept,raceOk};
  })()`);
  assert.equal(proto.hasExpiry,true);assert.equal(proto.claimed,true);assert.equal(proto.still,true,'claim does not consume');
  assert.equal(proto.other.ok,false);assert.equal(proto.other.error,'busy','one owner at a time');
  assert.equal(proto.stillAfterFail,true);assert.equal(proto.again,true);assert.equal(proto.confirmed,true);
  assert.equal(proto.gone,true,'confirm consumes the payload');assert.equal(proto.afterConfirm.ok,false);assert.equal(proto.afterConfirm.error,'missing');
  assert.equal(proto.expired.ok,false);assert.equal(proto.expired.error,'expired');assert.equal(proto.expGone,true);assert.equal(proto.swept,true);
  assert.equal(proto.raceOk,1,'two simultaneous claims: exactly one owner wins');
  checks.push('handoff payloads expire, are swept, have one owner and are consumed only on confirm');

  // 2. A slow-but-alive overlay does not open a second tab; a blocked overlay falls back to one tab.
  const articlePage=await open(base+'/article.html');
  await until('article',()=>evaluate(articlePage,"document.readyState==='complete'"));
  await evaluate(worker,`(async()=>{const tab=(await chrome.tabs.query({})).find(t=>t.url?.endsWith('/article.html'));await read(tab);return true})()`);
  const frame=await attach((await target('iframe',`chrome-extension://${id}/app/index.html`)).targetId);
  await until('save button',()=>evaluate(frame,"!!document.getElementById('sr-save') && document.getElementById('splash').classList.contains('hidden')"));
  await sleep(5500);
  const readerTabsWhileAlive=(await targets()).filter(t=>t.type==='page'&&t.url.startsWith(`chrome-extension://${id}/app/index.html`));
  assert.equal(readerTabsWhileAlive.length,0,'a claimed slow-start overlay never opens a second tab');
  await until('first payload consumed',()=>evaluate(worker,`(async()=>{const all=await chrome.storage.session.get(null);return Object.keys(all).filter(k=>/^sr:[0-9a-f-]+$/i.test(k)).length===0})()`));
  await evaluate(frame,"document.getElementById('sr-close').click()");
  await until('overlay closed',()=>evaluate(articlePage,"!document.getElementById('speedready-frame')"));
  // A claim from the frame arrives while the fallback removes that frame: the new tab must still get the text.
  await evaluate(worker,`(()=>{const real=chrome.scripting.executeScript.bind(chrome.scripting);
    chrome.scripting.executeScript=async o=>{
      if(String(o.func).includes("getElementById('speedready-frame')?.remove()")&&!o.args){
        const all=await chrome.storage.session.get(null);
        for(const k of Object.keys(all))if(/^sr:[0-9a-f-]+$/i.test(k)){globalThis.lateClaims=(globalThis.lateClaims||0)+1;serial(()=>claimHandoff(k.slice(3),'removed frame'))}
      }
      return real(o);
    }})()`);
  const blockedPage=await open(base+'/blocked.html');
  await until('blocked',()=>evaluate(blockedPage,"document.readyState==='complete'"));
  await evaluate(worker,`(async()=>{const tab=(await chrome.tabs.query({})).find(t=>t.url?.endsWith('/blocked.html'));await read(tab);return true})()`);
  const extReader=await until('fallback tab',async()=>{const ts=await targets();const t=ts.find(x=>x.type==='page'&&x.url.startsWith(`chrome-extension://${id}/app/index.html`));return t?t:null});
  const extTab=await attach(extReader.targetId);
  assert.equal(await evaluate(worker,'globalThis.lateClaims'),1);
  const loaded=await until('fallback book',()=>evaluate(extTab,"S.book?.temporary && document.getElementById('splash').classList.contains('hidden') && ({title:S.book.title,words:S.book.words.length,tmp:S.book.temporary})"));
  assert.equal(loaded.title,'Blocked overlay');assert.ok(loaded.words>100);assert.equal(loaded.tmp,true);
  await until('overlay removed',()=>evaluate(blockedPage,"!document.getElementById('speedready-frame')"));
  const extTabs=(await targets()).filter(t=>t.type==='page'&&t.url.startsWith(`chrome-extension://${id}/app/index.html`));
  assert.equal(extTabs.length,1,'fallback opens exactly one reader tab');
  await until('fallback payload consumed',()=>evaluate(worker,`(async()=>{const all=await chrome.storage.session.get(null);return Object.keys(all).filter(k=>/^sr:[0-9a-f-]+$/i.test(k)).length===0})()`));
  checks.push('a claimed overlay never opens a second tab; a blocked overlay falls back to one tab and consumes the payload');

  // 3. An expired handoff shows an error screen with a way out to the library.
  const badToken=await evaluate(worker,`(async()=>{const t=await hand({text:'gone'});const k='sr:'+t,it=(await chrome.storage.session.get(k))[k];it.exp=Date.now()-1;await chrome.storage.session.set({[k]:it});return t})()`);
  const badTab=await open(`chrome-extension://${id}/app/index.html#text=${badToken}`);
  await until('error screen',()=>evaluate(badTab,"!!document.getElementById('sr-error')"));
  const err=await evaluate(badTab,`({text:document.getElementById('sr-error').textContent,buttons:[...document.querySelectorAll('#sr-error button')].map(b=>b.textContent)})`);
  assert.ok(/too long ago/.test(err.text),err.text);assert.ok(err.buttons.some(b=>/Open my library/.test(b)),err.buttons);
  await evaluate(badTab,"document.querySelector('#sr-error button').click()");
  await until('library way out',()=>evaluate(badTab,"!document.getElementById('sr-error') && S.bootPromise && document.getElementById('splash').classList.contains('hidden')"));
  checks.push('failed handoff shows an error with a way out');

  // 4. Save to library carries position, marks and settings and reading continues in the saved copy.
  await evaluate(worker,`(async()=>{const tab=(await chrome.tabs.query({})).find(t=>t.url?.endsWith('/article.html'));await read(tab);return true})()`);
  const saveFrame=await attach((await target('iframe',`chrome-extension://${id}/app/index.html`)).targetId);
  await until('save button',()=>evaluate(saveFrame,"!!document.getElementById('sr-save') && document.getElementById('splash').classList.contains('hidden')"));
  const saved=await evaluate(saveFrame,`(async()=>{
    S.i=7;S.shown=7;show(false);S.wpm=333;setMode('rsvp');await toggleBookmark();
    const before={title:S.book.title,pos:S.i,marks:[...S.bookmarks],wpm:S.wpm,mode:S.mode,tmp:!!S.book.temporary};
    await document.getElementById('sr-save').onclick();
    const entry=lib().find(b=>b.title===before.title);
    const id=entry&&entry.id;
    return {before,entry,disabled:!document.getElementById('sr-save'),currentId:S.book.id,currentTmp:!!S.book.temporary,
      pos:LS.get('pos:'+id,null),marks:LS.get('marks:'+id,null),prefs:LS.get('prefs:'+id,null),last:LS.get('lastBook'),
      body:entry?!!(await libraryBook(id)):false,toast:document.getElementById('toast').textContent};
  })()`);
  assert.equal(saved.disabled,true);assert.equal(saved.entry.title,'Handoff article');
  assert.equal(saved.currentId,saved.entry.id,'reading continues in the saved copy');
  assert.equal(saved.currentTmp,false);assert.equal(saved.body,true);
  assert.equal(saved.pos,7);assert.deepEqual(saved.marks,[7]);assert.equal(saved.prefs.wpm,333);assert.equal(saved.prefs.mode,'rsvp');
  assert.equal(saved.last,saved.entry.id);assert.ok(/Saved to library/.test(saved.toast),saved.toast);
  checks.push('Save to library carries position, marks and settings and keeps reading in the saved copy');

  // 5. Popup does not write on open and reverts with a message when storage refuses a change.
  const popup=await attach((await call('Target.createTarget',{url:'about:blank'})).targetId);
  await call('Page.addScriptToEvaluateOnNewDocument',{source:`window.__lsWrites=0;window.__chromeWrites=0;
    const real=Storage.prototype.setItem;Storage.prototype.setItem=function(...a){window.__lsWrites++;return real.apply(this,a)};
    try{const s=chrome.storage.local.set.bind(chrome.storage.local);chrome.storage.local.set=function(...a){window.__chromeWrites++;return s(...a)}}catch{}`},popup);
  await call('Page.navigate',{url:`chrome-extension://${id}/popup.html`},popup);
  await until('popup',()=>evaluate(popup,"document.getElementById('wpm-val') && document.getElementById('wpm-val').textContent"));
  const noWrites=await evaluate(popup,"({ls:window.__lsWrites,chrome:window.__chromeWrites})");
  assert.equal(noWrites.ls,0,'popup must not write localStorage on open');
  assert.equal(noWrites.chrome,0,'popup must not write chrome storage on open');
  const initial=await evaluate(popup,"document.getElementById('wpm-val').textContent");
  await evaluate(popup,"Storage.prototype.setItem=function(){throw new Error('quota')}");
  await evaluate(popup,"document.getElementById('wpm-up').click()");
  await until('prefs error',()=>evaluate(popup,"!document.getElementById('prefs-error').hidden"));
  const fail=await evaluate(popup,"({val:document.getElementById('wpm-val').textContent,err:document.getElementById('prefs-error').textContent})");
  assert.equal(fail.val,initial,'failed pref change is reverted');assert.ok(/Could not save/.test(fail.err),fail.err);
  checks.push('popup preferences do not write on open and revert on failed save');

  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({checks},null,2));
}finally{
  ws?.close();browser.kill();server.close();await sleep(300);await rm(work,{recursive:true,force:true});
}
