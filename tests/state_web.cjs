#!/usr/bin/env node
// Regression checks for issue 32: stored data, write honesty, tabs, library, erasure and imports.
// Uses Playwright with a temporary profile and a local server. Run:
//   PLAYWRIGHT_MODULE=... CHROMIUM=... node tests/state_web.cjs
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=process.env.WEB_ROOT||path.resolve(__dirname,'..','web');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.json':'application/json','.gz':'application/gzip','.svg':'image/svg+xml'};
function serve(){
  return new Promise(ok=>{
    const srv=http.createServer((req,res)=>{
      const u=new URL(req.url,'http://x');let f=u.pathname==='/'?'/index.html':u.pathname;
      if(f==='/sw.js'){res.statusCode=404;return res.end('')}
      const file=path.resolve(root,'.'+decodeURIComponent(f));
      if(!file.startsWith(root+path.sep)){res.statusCode=403;return res.end('')}
      fs.readFile(file,(e,d)=>{if(e){res.statusCode=404;return res.end('')}res.setHeader('Content-Type',mime[path.extname(f)]||'application/octet-stream');res.end(d)});
    });
    srv.listen(0,'127.0.0.1',()=>ok({srv,base:'http://127.0.0.1:'+srv.address().port}));
  });
}
const waitBoot=async p=>{await p.locator('#splash').waitFor({state:'hidden',timeout:20000});await p.waitForFunction(()=>typeof S!=='undefined'&&S.book&&S.book.words.length>0)};
(async()=>{
  const {srv,base}=await serve();
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM||undefined});
  const checks=[];
  const fresh=async()=>{
    const ctx=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
    const p=await ctx.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
    await p.goto(base);await waitBoot(p);
    return {ctx,p,errors};
  };
  try{
    // 1. Damaged stored data: copied to a backup first, told once, readable parts survive.
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(()=>{
        localStorage.setItem('sr:learned','not-json');
        localStorage.setItem('sr:vocab',JSON.stringify([['ok','lemma','gloss','sent','book','de:lemma>pt'],5]));
        localStorage.setItem('sr:days',JSON.stringify({'2026-12-29':42,bad:-1}));
        localStorage.setItem('sr:pos:starter','oops');
        localStorage.setItem('sr:marks:starter','{"x":1}');
        localStorage.setItem('sr:library',JSON.stringify([{id:'kept',title:'Kept book'},{bad:true}]));
      });
      await p.reload();await waitBoot(p);
      const got=await p.evaluate(()=>({
        backups:Object.fromEntries(Object.keys(localStorage).filter(k=>k.startsWith('sr:backup:')).map(k=>[k,localStorage.getItem(k)])),
        vocab:S.vocab,days:LS.get('days',{}),library:LS.get('library',[]),
        notice:document.querySelector('#notice-text').textContent,noticeOn:document.querySelector('#notice').classList.contains('on'),
        learnedKey:localStorage.getItem('sr:learned'),
      }));
      assert.ok(Object.entries(got.backups).some(([k,v])=>k.includes('learned')&&v==='not-json'),'learned raw value kept in backup');
      assert.ok(Object.entries(got.backups).some(([k,v])=>k.includes('days')&&v.includes('2026-12-29')),'days raw value kept in backup');
      assert.ok(Object.entries(got.backups).some(([k,v])=>k.includes('vocab')&&v.includes('"ok"')),'vocab raw value kept in backup');
      assert.equal(got.vocab.length,1);assert.equal(got.vocab[0][0],'ok');
      assert.equal(got.days['2026-12-29'],42);assert.ok(!('bad' in got.days));
      assert.equal(got.library.length,1);assert.equal(got.library[0].id,'kept');
      assert.ok(got.noticeOn&&/could not be read/.test(got.notice)&&/backup/.test(got.notice),got.notice);
      assert.notEqual(got.learnedKey,'[]');   // no empty default saved over the unreadable value
      assert.deepEqual(errors,[]);
      await p.reload();await waitBoot(p);
      assert.equal(await p.locator('#notice').evaluate(e=>e.classList.contains('on')),false,'damage notice only once');
      checks.push('damaged data backed up, salvaged, announced once');
      await ctx.close();
    }
    // 2. Failed writes stay honest and offer Try again; bookmark star/counter wait for persistence.
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(()=>{
        window.__realSet=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
          if(k==='sr:marks:starter'||k==='sr:learned'||k==='sr:days')throw new DOMException('quota','QuotaExceededError');
          return window.__realSet.call(this,k,v);
        };
      });
      await p.locator('#b-mark').click();
      await p.waitForFunction(()=>document.querySelector('#notice').classList.contains('on'));
      let v=await p.evaluate(()=>({star:$('#b-mark').textContent,notice:$('#notice-text').textContent,actions:[...document.querySelectorAll('#notice-actions button')].map(b=>b.textContent),toast:$('#toast').textContent,marks:LS.get('marks:starter',[])}));
      assert.equal(v.star,'☆','star must not claim a bookmark that failed');
      assert.deepEqual(v.marks,[]);
      assert.ok(/bookmarks/.test(v.notice),v.notice);
      assert.ok(v.actions.some(x=>/Try again/.test(x)),v.actions);
      assert.ok(!/Bookmark|Marcar/.test(v.toast)||v.toast==='','no success toast before write');
      await p.evaluate(()=>{Storage.prototype.setItem=window.__realSet});
      await p.locator('#notice-actions button',{hasText:'Try again'}).first().click();
      await p.waitForFunction(()=>$('#b-mark').textContent==='★');
      assert.deepEqual(await p.evaluate(()=>LS.get('marks:starter',[])),[0]);
      // days
      await p.evaluate(()=>{
        window.__realSet=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(k==='sr:days')throw new Error('quota');return window.__realSet.call(this,k,v)};
        S.readNow=75;
      });
      const before=await p.locator('#n-today').textContent();
      await p.evaluate(()=>countRead());
      await p.waitForFunction(()=>document.querySelector('#notice').classList.contains('on'));
      const after=await p.locator('#n-today').textContent();
      assert.equal(after,before,'counter must not claim unsaved reading days');
      assert.ok(/reading days/.test(await p.locator('#notice-text').textContent()));
      await p.evaluate(()=>{Storage.prototype.setItem=window.__realSet});
      await p.locator('#notice-actions button',{hasText:'Try again'}).first().click();
      await p.waitForFunction(()=>parseInt($('#n-today').textContent.replace(/,/g,''))>=75);
      assert.deepEqual(errors,[]);
      checks.push('failed writes are named with retry and no false success');
      await ctx.close();
    }
    // 3. Two tabs merge sets/lists with removals, newest position wins, days counted once.
    {
      const {ctx}=await fresh();
      const a=await ctx.newPage(),b=await ctx.newPage();
      for(const p of [a,b]){await p.goto(base);await waitBoot(p)}
      await a.evaluate(()=>setLearned('alpha',true));
      await b.evaluate(()=>setLearned('beta',true));
      await a.reload();await waitBoot(a);await b.reload();await waitBoot(b);
      let stored=await a.evaluate(()=>LS.get('learned',[]));
      assert.ok(stored.includes('de:alpha')&&stored.includes('de:beta'),JSON.stringify(stored));
      await a.evaluate(()=>setLearned('alpha',false));
      await b.evaluate(()=>setLearned('gamma',true));   // b still has alpha in memory, must not resurrect it
      stored=await a.evaluate(()=>LS.get('learned',[]));
      assert.ok(!stored.includes('de:alpha')&&stored.includes('de:beta')&&stored.includes('de:gamma'),JSON.stringify(stored));
      // bookmarks union and removals
      await a.evaluate(()=>toggleBookmark()); // adds S.i=0
      await b.evaluate(()=>{S.i=10;S.shown=10;return toggleBookmark()});
      let marks=await a.evaluate(()=>LS.get('marks:starter',[]));
      assert.ok(marks.includes(0)&&marks.includes(10),JSON.stringify(marks));
      await a.evaluate(()=>{S.i=0;S.shown=0;return toggleBookmark()}); // remove 0
      await b.evaluate(()=>{S.i=30;S.shown=30;return toggleBookmark()}); // add 3
      marks=await a.evaluate(()=>LS.get('marks:starter',[]));
      assert.ok(!marks.includes(0)&&marks.includes(10)&&marks.includes(30),JSON.stringify(marks));
      // days once
      await a.evaluate(()=>{S.readNow=100});
      await b.evaluate(()=>{S.readNow=200});
      await Promise.all([a.evaluate(()=>countRead()),b.evaluate(()=>countRead())]);
      const days=await a.evaluate(()=>LS.get('days',{}));
      assert.equal(Object.values(days).reduce((x,y)=>x+y,0),300,JSON.stringify(days));
      // newest position wins even if an older tab saves last
      await b.evaluate(()=>{S.i=4;S.shown=0;S.posAt=Date.now()+5000;return save()});
      await a.evaluate(()=>{S.i=1;S.shown=0;S.posAt=Date.now();return save()});
      assert.equal(await a.evaluate(()=>LS.get('pos:starter',0)),4);
      checks.push('two tabs merge sets/lists, newest position wins, days count once');
      await ctx.close();
    }
    // 4. Book removal waits for the body, asks about words, leaves words unless chosen, recovers orphans.
    {
      const {ctx,p,errors}=await fresh();
      const ids=await p.evaluate(async()=>{
        const mk=(title,text,id)=>{const book=textToBook(text,title,id);return book};
        const b1=mk('Remove One','First book words here.','f:one.txt:10');
        await saveBook(b1);
        const b2=mk('Remove Two','Second book words here.','f:two.txt:10');
        await saveBook(b2);
        S.vocab=[['w','w','g','First book words here.','Remove One','de:w>pt']];LS.set('vocab',S.vocab);
        buildLibrary();
        return b1.id;
      });
      // open remove dialog via library button
      await p.locator('#b-library').click();
      await p.locator('#library .book',{hasText:'Remove One'}).locator('.rm').click();
      await p.locator('#s-remove').waitFor({state:'visible'});
      assert.ok((await p.locator('#rm-text').textContent()).includes('Remove One'));
      assert.ok((await p.locator('#s-remove').textContent()).includes('words you looked up'));
      // body delete failure keeps book listed with message
      await p.evaluate(()=>{
        const proto=IDBObjectStore.prototype,real=proto.delete;
        proto.delete=function(...a){proto.delete=real;throw new Error('disk');};
      });
      await p.locator('#rm-keep').click();
      await p.waitForFunction(()=>document.querySelector('#notice').classList.contains('on'));
      let state=await p.evaluate(async id=>({bodies:!!(await libraryBook(id)),lib:lib().map(x=>x.id),notice:$('#notice-text').textContent}),ids);
      assert.ok(state.bodies&&state.lib.includes(ids),'body deletion failure keeps book');
      assert.ok(/Could not remove/.test(state.notice),state.notice);
      // retry keeps words
      await p.locator('#notice-actions button',{hasText:'Try again'}).first().click();
      await p.waitForFunction(id=>!(lib()||[]).some(x=>x.id===id),ids);
      state=await p.evaluate(async id=>({body:await libraryBook(id),lib:lib().map(x=>x.id),vocab:S.vocab.map(v=>v[0]),pos:localStorage.getItem('sr:pos:'+id),marks:localStorage.getItem('sr:marks:'+id)}),ids);
      assert.equal(state.body??null,null);assert.ok(!state.lib.includes(ids));
      assert.deepEqual(state.vocab,['w']);assert.equal(state.pos,null);assert.equal(state.marks,null);
      // remove second with words
      await p.locator('#b-library').click();
      await p.locator('#library .book',{hasText:'Remove Two'}).locator('.rm').click();
      await p.locator('#rm-words').click();
      await p.waitForFunction(()=>!lib().some(x=>x.title==='Remove Two'));
      // orphan body is recovered, tombstoned body is removed
      await p.evaluate(async()=>{
        await idb('readwrite',s=>s.put(textToBook('Orphan text survives.','Orphan book','orphan1'),'book:orphan1'));
        await idb('readwrite',s=>s.put(textToBook('Deleted by reader.','Deleted book','orphan2'),'book:orphan2'));
        LS.set('removed:library',{orphan2:Date.now()});
      });
      await p.reload();await waitBoot(p);
      state=await p.evaluate(async()=>({lib:lib(),b1:await libraryBook('orphan1'),b2:await libraryBook('orphan2')}));
      const rec=state.lib.find(x=>x.id==='orphan1');
      assert.ok(rec&&rec.recovered===true,'orphan appears as recovered');
      assert.ok(state.b1&&state.b1.title==='Orphan book');
      assert.equal(state.b2??null,null,'reader-deleted body is cleaned, not recovered');
      assert.ok(!state.lib.some(x=>x.id==='orphan2'));
      assert.deepEqual(errors,[]);
      checks.push('book removal confirmed, words asked, orphans recovered except deleted');
      await ctx.close();
    }
    // 5. Delete everything: lists what goes, exports words, keeps analytics choice, wipes memory/tabs, resumes.
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(async()=>{
        localStorage.setItem('sr:analytics','false');localStorage.setItem('sr:anon','anon-1');
        localStorage.setItem('sr:backup:learned:1','raw');localStorage.setItem('sr:goal','2500');
        await saveBook(textToBook('Book to wipe','Wipe book','f:wipe.txt:9'));
        S.vocab=[['wipe','wipe','g','Book to wipe','Wipe book','de:wipe>pt']];LS.set('vocab',S.vocab);
      });
      const other=await ctx.newPage();await other.goto(base);await waitBoot(other);
      await p.locator('#b-settings').click();
      const dl=p.waitForEvent('download');
      await p.locator('#b-delete-all').click();
      const text=await p.locator('#s-delete-all').textContent();
      for(const word of ['books','positions','bookmarks','words','reading days','settings','backups','usage id'])assert.ok(text.includes(word),'confirmation names '+word);
      await p.locator('#da-export').click();
      await dl;
      await p.waitForFunction(()=>/Download started/.test($('#toast').textContent));
      await p.locator('#da-confirm').click();
      await p.waitForEvent('load');await waitBoot(p);
      const left=await p.evaluate(async()=>({
        keys:Object.keys(localStorage).filter(k=>k.startsWith('sr:')),
        analytics:localStorage.getItem('sr:analytics'),anon:localStorage.getItem('sr:anon'),
        vocab:S.vocab.length,learned:S.learned.size,book:await libraryBook('f:wipe.txt:9'),goal:LS.get('goal',1000),
      }));
      assert.ok(!left.keys.some(k=>k.includes(':backup:')||k==='sr:anon'||k==='sr:learned'||k==='sr:vocab'||k==='sr:days'||k==='sr:library'||k==='sr:wipe'),JSON.stringify(left.keys));
      assert.equal(left.analytics,'false');assert.equal(left.anon,null);
      assert.equal(left.vocab,0);assert.equal(left.learned,0);assert.equal(left.book??null,null);assert.equal(left.goal,1000);
      await other.waitForTimeout(800);
      assert.equal(await other.evaluate(()=>localStorage.getItem('sr:wipe')),null);
      // interrupted wipe finishes at next start
      await p.evaluate(async()=>{
        localStorage.setItem('sr:learned',JSON.stringify(['de:x']));localStorage.setItem('sr:goal','2500');
        localStorage.setItem('sr:analytics','true');localStorage.setItem('sr:anon','anon-x');localStorage.setItem('sr:wipe','true');
        await idb('readwrite',s=>s.put({id:'x',title:'X',words:['x']},'book:x'));
      });
      await p.reload();await waitBoot(p);
      const resumed=await p.evaluate(async()=>({keys:Object.keys(localStorage).filter(k=>k.startsWith('sr:')),x:await libraryBook('x'),goal:LS.get('goal',1000)}));
      assert.ok(!resumed.keys.includes('sr:wipe'));assert.equal(resumed.x??null,null);assert.equal(resumed.goal,1000);
      assert.deepEqual(errors,[]);
      checks.push('delete everything is complete, honest, resumable and keeps the analytics choice');
      await ctx.close();
    }
    // 6. Vocabulary: single delete, 5000 cap warns and offers export instead of dropping.
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(()=>{
        const many=Array.from({length:5000},(_,i)=>['w'+i,'w'+i,'g','s','b','de:w'+i+'>pt']);
        LS.set('vocab',many);
      });
      await p.reload();await waitBoot(p);
      await p.evaluate(async()=>{await remember('newword','newword','gloss',0)});
      await p.waitForFunction(()=>document.querySelector('#notice').classList.contains('on'));
      const v=await p.evaluate(()=>({len:S.vocab.length,first:S.vocab[0][0],notice:$('#notice-text').textContent,actions:[...document.querySelectorAll('#notice-actions button')].map(b=>b.textContent)}));
      assert.equal(v.len,5000);assert.equal(v.first,'w0','oldest card must not be dropped silently');
      assert.ok(/full/.test(v.notice));assert.ok(v.actions.includes('Export for Anki'));
      await p.locator('#b-settings').click();await p.locator('#b-words').click();
      await p.locator('#s-words').waitFor({state:'visible'});
      await p.locator('#words-list .row').first().locator('button').click();
      await p.waitForFunction(()=>S.vocab.length===4999);
      assert.ok(await p.evaluate(()=>!!LS.get('removed:vocab',{})['de:w0>pt']));
      await p.reload();await waitBoot(p);
      assert.equal(await p.evaluate(()=>S.vocab.length),4999,'single word delete survives reload');
      assert.deepEqual(errors,[]);
      checks.push('words can be deleted singly; cap warns and offers export');
      await ctx.close();
    }
    // 7. Imports: per-file results stay, duplicate name gets its own id, no half-saved book, honest export.
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(async()=>{
        const a=new File(['same forty words '.repeat(40)+'ending alpha'],'same.txt');
        const b=new File(['same forty words '.repeat(40)+'ending bravo'],'same.txt');
        // make sizes equal by padding
        const size=Math.max(a.size,b.size);if(a.size<size)a=new File([a,' '.repeat(size-a.size)],'same.txt');
        window.__imp=await addBooks([a,b]);
      });
      await p.locator('#s-results').waitFor({state:'visible'});
      const res=await p.evaluate(async()=>({rows:document.querySelectorAll('#import-results .row').length,lib:lib().map(x=>x.id)}));
      assert.equal(res.rows,2,'one result per file stays on screen');
      assert.equal(res.lib.length,2,'two same-name different-text files get separate ids');
      const texts=await p.evaluate(async()=>Promise.all(lib().slice(0,2).map(async b=>(await libraryBook(b.id)).words.slice(-1)[0])));
      assert.deepEqual(texts.sort(),['alpha','bravo']);
      // no half-saved book when library list write fails
      await p.evaluate(()=>{
        window.__realSet=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(k==='sr:library'||k==='sr:removed:library')throw new Error('quota');return window.__realSet.call(this,k,v)};
      });
      const failed=await p.evaluate(async()=>{
        const f=new File(['Half saved fail text.'],'half.txt');const r=await addBooks([f]);
        const bodyKeys=await idb('readonly',s=>s.getAllKeys());
        return {r,keys:bodyKeys.filter(k=>String(k).startsWith('book:')).length,notice:$('#notice-text').textContent,noticeOn:$('#notice').classList.contains('on')};
      });
      assert.equal(failed.r[0].status,'unsaved');
      assert.ok(!failed.keys||failed.keys<=3);
      const halfBody=await p.evaluate(async()=>{const keys=await idb('readonly',s=>s.getAllKeys());let n=0;for(const k of keys){if(String(k).startsWith('book:')){const b=await idb('readonly',s=>s.get(k));if(b&&b.title==='half')n++}}return n});
      assert.equal(halfBody,0,'failed import leaves no body behind');
      await p.evaluate(()=>{Storage.prototype.setItem=window.__realSet});
      // export says download started, and old client toast was "File saved"
      await p.locator('#b-results-close').click();
      await p.evaluate(()=>{S.vocab=[['w','w','g','s','b','de:w>pt']]});
      await p.locator('#b-settings').click();
      const dl=p.waitForEvent('download');
      await p.locator('#b-export').click();
      await dl;
      const toast=await p.locator('#toast').textContent();
      assert.ok(/Download started/.test(toast)&&!/File saved/.test(toast),toast);
      checks.push('imports report each file, keep duplicates separate, roll back failures, honest export');
      await ctx.close();
    }
    console.log(JSON.stringify({checks},null,2));
  }finally{await browser.close();srv.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
