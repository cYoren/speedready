#!/usr/bin/env node
// Regression checks for issue 32: stored data, write honesty, tabs, library, erasure and imports.
// Uses Playwright with a temporary profile and a local server. Run:
//   PLAYWRIGHT_MODULE=... CHROMIUM=... node tests/state_web.cjs
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=process.env.WEB_ROOT||path.resolve(__dirname,'..','web');
const chromeRoot=path.resolve(__dirname,'..','chrome');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.json':'application/json','.gz':'application/gzip','.svg':'image/svg+xml','.css':'text/css'};
function serve(){
  return new Promise(ok=>{
    const srv=http.createServer((req,res)=>{
      const u=new URL(req.url,'http://x');let f=u.pathname==='/'?'/index.html':u.pathname;
      if(f==='/sw.js'){res.statusCode=404;return res.end('')}
      const underChrome=f.startsWith('/chrome/'),baseDir=underChrome?chromeRoot:root;
      const rel=underChrome?f.slice('/chrome/'.length):f;
      const file=path.resolve(baseDir,'.'+decodeURIComponent('/'+rel));
      if(!file.startsWith(baseDir+path.sep)){res.statusCode=403;return res.end('')}
      fs.readFile(file,(e,d)=>{if(e){res.statusCode=404;return res.end('')}res.setHeader('Content-Type',mime[path.extname(f)]||'application/octet-stream');res.end(d)});
    });
    srv.listen(0,'127.0.0.1',()=>ok({srv,base:'http://127.0.0.1:'+srv.address().port}));
  });
}
const waitBoot=async p=>{await p.locator('#splash').waitFor({state:'hidden',timeout:20000});await p.waitForFunction(()=>typeof S!=='undefined'&&S.book&&S.book.words.length>0,null,{polling:100})};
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
    // The rule: the stored text is the book. A read failure or a refused write never removes it, and the app always starts.
    {
      const {ctx,p}=await fresh();
      const got=await p.evaluate(async()=>{
        const b=await saveBook(textToBook('one two three four','Private','f:private.txt:19'));buildLibrary();
        const get=IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get=function(k){if(k==='book:'+b.id)throw Error('busy');return get.call(this,k)};
        await document.querySelectorAll('#library .book button:first-child')[1].onclick();
        IDBObjectStore.prototype.get=get;
        const listedAfterReadError=listed(b.id);
        await loadBook(b);S.i=2;show();await save();await toggleBookmark();
        const set=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(k==='sr:library')throw Error('quota');return set.call(this,k,v)};
        await removeBook(b,false);Storage.prototype.setItem=set;
        const intact=[!!await libraryBook(b.id),!S.book.temporary,LS.get('pos:'+b.id),LS.get('marks:'+b.id)];
        const says=$('#notice-text').textContent;
        await document.querySelector('#notice-actions button').onclick();
        const left=Object.keys(localStorage).filter(k=>localStorage.getItem(k).includes('private')||k.includes('private'));
        // A transaction the browser aborts must fail, not hang: the lock would never be released.
        const unfinished={get error(){throw Error('not finished')}};
        const aborted=await Promise.race([idb('readwrite',s=>{s.put(1,'x');s.transaction.abort();return unfinished}).then(()=>'saved',()=>'refused'),new Promise(r=>setTimeout(r,3000,'hangs'))]);
        if(aborted!=='refused')return aborted;
        return [listedAfterReadError,intact,/Could not remove/.test(says),await libraryBook(b.id)??null,left,S.book.id,notices.length];
      });
      assert.deepEqual(got,[true,[true,true,2,[2]],true,null,[],'starter',0]);
      checks.push('refused removal leaves the book whole, and Try again leaves nothing behind');
      await ctx.close();
    }
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(async()=>{
        await loadBook(await saveBook(textToBook('one two three four','Mine','f:mine.txt:19')));S.i=3;show();await save();
        for(const k of ['goal','wpm','size','rate'])localStorage.setItem('sr:'+k,'0');
        localStorage.setItem('sr:prefs:'+S.book.id,'{"wpm":0}');localStorage.setItem('sr:library','not a list');
      });
      await p.reload();await waitBoot(p);
      assert.deepEqual(await p.evaluate(()=>[goal(),S.wpm,S.size,S.rate,S.book.title,S.i,lib().length]),[1000,120,19,.9,'Mine',3,1]);
      // The text cannot be read during one start: the app opens anyway and returns to the book on the next start.
      await ctx.addInitScript(()=>{if(sessionStorage.getItem('noIdb'))IDBObjectStore.prototype.get=IDBObjectStore.prototype.getAllKeys=()=>{throw Error('busy')}});
      await p.evaluate(()=>sessionStorage.setItem('noIdb','1'));await p.reload();await waitBoot(p);
      assert.deepEqual(await p.evaluate(()=>[S.book.id,lib().length]),['starter',1]);
      await p.evaluate(()=>sessionStorage.removeItem('noIdb'));await p.reload();await waitBoot(p);
      assert.deepEqual(await p.evaluate(()=>[S.book.title,S.i]),['Mine',3]);
      assert.deepEqual(errors,[]);checks.push('zero goal, bad settings, a damaged list and an unreadable text do not stop the start');
      await ctx.close();
    }
    {
      const {ctx,p}=await fresh();
      const other=await ctx.newPage();await other.goto(base);await waitBoot(other);
      const got=await p.evaluate(async()=>{   // stored but not listed: everything about it is still saved
        const set=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(k==='sr:library')throw Error('quota');return set.call(this,k,v)};
        const b=await saveBook(textToBook('one two three four','Queued','f:same.txt:18'));await loadBook(b);await stillStored(b);
        unsaved.clear();notices.length=0;window.queued=b;
        Storage.prototype.setItem=function(k,v){if(k==='sr:marks:'+b.id)throw Error('quota');return set.call(this,k,v)};
        await setBookmarkAt(1,true);await setBookmarkAt(3,true);
        Storage.prototype.setItem=set;
        const oneNotice=notices.length,retried=await retryUnsaved();
        S.i=2;show();await save();
        return [oneNotice,retried,notices.length,LS.get('marks:'+b.id,[]),LS.get('pos:'+b.id,null)];
      });
      assert.deepEqual(got,[1,true,0,[1,3],2]);
      // Everything about the book is refused and waits for Try again. Then another tab removes the book, and a different
      // text with the same file name and size comes in: neither the old tab nor its retries may reach it.
      await p.evaluate(async()=>{
        const set=Storage.prototype.setItem;window.realSet=set;
        Storage.prototype.setItem=function(k,v){if(/^sr:(pos|marks|prefs|clean):/.test(k))throw Error('quota');return set.call(this,k,v)};
        S.i=3;show();S.wpm=402;await save();await setBookmarkAt(2,true);Storage.prototype.setItem=set;
      });
      assert.ok(await p.evaluate(()=>unsaved.size)>0);
      const next=await other.evaluate(async()=>{
        await rebuildLibrary();const old=lib()[0];await loadBook(await libraryBook(old.id));askRemove(old);   // a dialog left open
        await removeBook(old,false);
        const b=await saveBook(textToBook('five six seven eig','Next','f:same.txt:18'));buildLibrary();
        await $('#rm-keep').onclick();
        return {old:old.id,id:b.id,there:!!await libraryBook(b.id),listed:lib().map(x=>x.id)};
      });
      assert.notEqual(next.id,next.old);assert.equal(next.there,true,'a stale dialog removes only its own book');assert.deepEqual(next.listed,[next.id]);
      await p.waitForFunction(()=>S.book.temporary);
      const recreated=await p.evaluate(async()=>{
        await retryUnsaved();queued.lang='fr';await saveLanguage(queued);
        S.i=1;show();S.wpm=401;await save();await toggleBookmark();saveSync();
        return [Object.keys(localStorage).filter(k=>/^sr:(pos|marks|prefs|clean):f:/.test(k)),(await libraryBook(lib()[0].id)).lang];
      });
      assert.deepEqual(recreated[0],[]);assert.notEqual(recreated[1],'fr');
      // Removed elsewhere while this tab cannot read the texts: nothing is written on a guess.
      const guess=await p.evaluate(async()=>{
        const b=await saveBook(textToBook('nine ten eleven twelve','Gone','f:gone.txt:22'));await loadBook(b);await stillStored(b);
        await idb('readwrite',s=>s.delete('book:'+b.id));LS.set('library',lib().filter(x=>x.id!==b.id));
        for(const k of ['pos:'+b.id,'pos:'+b.id+':at','marks:'+b.id,'clean:'+b.id])LS.remove(k);
        const get=IDBObjectStore.prototype.getKey;IDBObjectStore.prototype.getKey=()=>{throw Error('busy')};
        S.i=2;show();const ok=await save();IDBObjectStore.prototype.getKey=get;
        return [ok,await retryUnsaved(),b.temporary,Object.keys(localStorage).filter(k=>k.includes('f:gone'))];
      });
      assert.deepEqual(guess,[false,true,true,[]]);
      checks.push('an unlisted book saves and retries; a removed one is never written again');
      await ctx.close();
    }
    // State captured from the released page (master 5ffa050): nothing is lost and nothing is called damaged.
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(async()=>{
        const first=textToBook('Chapter one.\n\nThe first released book has some words to read here.','first','f:first.txt:66');
        const second=textToBook('A second released book with other words entirely in it.','second','f:second.txt:55');
        await idb('readwrite',s=>{s.put(first,'book:'+first.id);return s.put(second,'book:'+second.id)});
        localStorage.clear();
        for(const [k,v] of Object.entries({
          'marks:f:first.txt:66':'[3]','marks:f:second.txt:55':'[]','days':'{"2026-12-29":60}',
          'prefs:f:second.txt:55':'{"wpm":310,"mode":"rsvp","gloss":true,"tts":false}','prefs:f:first.txt:66':'{"wpm":310,"mode":"pacer","gloss":true,"tts":false}',
          'library':'[{"id":"f:second.txt:55","title":"second","lang":"en","n":10,"fp":"A second released book with other words entirely in it."},{"id":"f:first.txt:66","title":"first","lang":"en","n":12,"fp":"Chapter one. The first released book has some words to read here."}]',
          'unknown':'["de:Tür"]','learned':'["de:Haus"]','clean:f:first.txt:66':'true','clean:f:second.txt:55':'true','pos:starter':'25','wpm':'310','goal':'2500',
          'marks:starter':'[25]','pos:f:first.txt:66':'3','dark':'true','vocab':'[["Haus","Haus","house","Das Haus.","Buch","de:Haus>en"],["alt","alt","old","Alt.","Buch"]]',
          'lastBook':'"f:second.txt:55"','prefs:starter':'{"wpm":120,"mode":"pacer","gloss":true,"tts":false}','rate':'1.1','pos:f:second.txt:55':'1','size':'20',
        }))localStorage.setItem('sr:'+k,v);
      });
      await p.reload();await waitBoot(p);
      const got=await p.evaluate(async()=>{
        const now=[S.book.title,S.i,S.mode,S.wpm,goal(),S.size,S.rate,S.vocab.length,S.learned.size,S.unknown.size,LS.get('days',{})['2026-12-29'],notices.length,lib().map(b=>b.title)];
        await loadBook(await libraryBook('f:first.txt:66'));now.push(S.i,S.bookmarks);
        await loadBook(await starterBook());now.push(S.i,S.bookmarks,Object.keys(localStorage).filter(k=>k.includes('backup')));
        return now;
      });
      assert.deepEqual(got,['second',1,'rsvp',310,2500,20,1.1,2,1,1,60,0,['second','first'],3,[3],25,[25],[]]);
      assert.deepEqual(errors,[]);checks.push('state written by the released version opens unchanged');
      await ctx.close();
    }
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
      await p.evaluate(()=>{S.i=5;S.shown=5;show(false)});
      await p.locator('#b-mark').click();
      await p.waitForFunction(()=>document.querySelector('#notice').classList.contains('on'));
      let v=await p.evaluate(()=>({star:$('#b-mark').textContent,notice:$('#notice-text').textContent,actions:[...document.querySelectorAll('#notice-actions button')].map(b=>b.textContent),toast:$('#toast').textContent,marks:LS.get('marks:starter',[])}));
      assert.equal(v.star,'☆','star must not claim a bookmark that failed');
      assert.deepEqual(v.marks,[]);
      assert.ok(/bookmarks/.test(v.notice),v.notice);
      assert.ok(v.actions.some(x=>/Try again/.test(x)),v.actions);
      assert.ok(!/Bookmark|Marcar/.test(v.toast)||v.toast==='','no success toast before write');
      await p.locator('#notice-actions button',{hasText:'Try again'}).first().click();
      await p.waitForFunction(()=>!document.querySelector('#notice-actions button').disabled);
      assert.equal(await p.evaluate(()=>notices.length),1,'a failed retry does not pile up notices');
      await p.evaluate(()=>{Storage.prototype.setItem=window.__realSet;S.i=20;S.shown=20;show(false)});
      await p.locator('#notice-actions button',{hasText:'Try again'}).first().click();
      await p.waitForFunction(()=>LS.get('marks:starter',[]).includes(5),null,{polling:100});
      assert.deepEqual(await p.evaluate(()=>LS.get('marks:starter',[])),[5],'retry saves the failed position, not the current one');
      // a second refused bookmark changes nothing
      await p.evaluate(()=>{
        window.__realSet=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(k==='sr:marks:starter')throw new Error('quota');return window.__realSet.call(this,k,v)};
        S.i=40;S.shown=40;show(false);
      });
      await p.locator('#b-mark').click();
      await p.waitForFunction(()=>document.querySelector('#notice').classList.contains('on'));
      assert.deepEqual(await p.evaluate(()=>LS.get('marks:starter',[])),[5],'a refused write leaves the stored bookmarks');
      assert.equal(await p.locator('#b-mark').textContent(),'☆');
      await p.evaluate(()=>{Storage.prototype.setItem=window.__realSet});
      await p.locator('#notice-actions button',{hasText:'Try again'}).first().click();
      await p.waitForFunction(()=>LS.get('marks:starter',[]).includes(40),null,{polling:100});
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
      // analytics choice write failure is reported and retries
      await p.evaluate(()=>{
        window.__realSet=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(k==='sr:analytics')throw new Error('quota');return window.__realSet.call(this,k,v)};
      });
      await p.locator('#b-settings').click();await p.locator('#t-analytics').click();
      await p.waitForFunction(()=>document.querySelector('#notice').classList.contains('on'));
      assert.ok(/usage statistics/.test(await p.locator('#notice-text').textContent()),await p.locator('#notice-text').textContent());
      assert.equal(await p.evaluate(()=>localStorage.getItem('sr:analytics')),null);
      await p.evaluate(()=>{Storage.prototype.setItem=window.__realSet});
      await p.locator('#notice-actions button',{hasText:'Try again'}).first().click();
      await p.waitForFunction(()=>localStorage.getItem('sr:analytics')==='false');
      assert.deepEqual(errors,[]);
      checks.push('failed writes are named with retry, roll back partial writes and save the failed position');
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
      await a.waitForFunction(()=>LS.get('learned',[]).includes('de:gamma'),null,{polling:100});
      stored=await a.evaluate(()=>LS.get('learned',[]));
      assert.ok(!stored.includes('de:alpha')&&stored.includes('de:beta')&&stored.includes('de:gamma'),JSON.stringify(stored));
      // bookmarks union and removals
      await a.evaluate(()=>toggleBookmark()); // adds S.i=0
      await b.evaluate(()=>{S.i=10;S.shown=10;return toggleBookmark()});
      await a.waitForFunction(()=>LS.get('marks:starter',[]).includes(10),null,{polling:100});
      let marks=await a.evaluate(()=>LS.get('marks:starter',[]));
      assert.ok(marks.includes(0)&&marks.includes(10),JSON.stringify(marks));
      await a.evaluate(()=>{S.i=0;S.shown=0;return toggleBookmark()}); // remove 0
      await b.evaluate(()=>{S.i=30;S.shown=30;return toggleBookmark()}); // add 3
      await a.waitForFunction(()=>LS.get('marks:starter',[]).includes(30),null,{polling:100});
      marks=await a.evaluate(()=>LS.get('marks:starter',[]));
      assert.ok(!marks.includes(0)&&marks.includes(10)&&marks.includes(30),JSON.stringify(marks));
      // days once
      await a.evaluate(()=>{S.readNow=100});
      await b.evaluate(()=>{S.readNow=200});
      await Promise.all([a.evaluate(()=>countRead()),b.evaluate(()=>countRead())]);
      await a.waitForFunction(()=>Object.values(LS.get('days',{})).reduce((x,y)=>x+y,0)===300,null,{polling:100});
      const days=await a.evaluate(()=>LS.get('days',{}));
      assert.equal(Object.values(days).reduce((x,y)=>x+y,0),300,JSON.stringify(days));
      // per-book prefs merge fields across tabs instead of overwriting the other tab's pace
      await b.evaluate(async()=>{S.wpm=300;await save()});
      await a.waitForFunction(()=>LS.get('prefs:starter',{}).wpm===300,null,{polling:100});
      await a.evaluate(async()=>{S.gloss=false;await save()});
      await a.waitForFunction(()=>LS.get('prefs:starter',{}).gloss===false,null,{polling:100});
      const prefs=await a.evaluate(()=>LS.get('prefs:starter',{}));
      assert.equal(prefs.wpm,300,'stale tab must not revert another tab pace');assert.equal(prefs.gloss,false);
      // newest position wins even if an older tab saves last
      await b.evaluate(()=>{S.i=4;S.shown=0;S.posAt=Date.now()+5000;return save()});
      await a.evaluate(()=>{S.i=1;S.shown=0;S.posAt=Date.now();return save()});
      await a.waitForFunction(()=>LS.get('pos:starter',0)===4,null,{polling:100});
      assert.equal(await b.evaluate(()=>LS.get('pos:starter',0)),4);
      checks.push('two tabs merge sets/lists, newest position wins, days count once');
      await ctx.close();
    }
    // 4. Book removal waits for the body, asks about words, leaves words unless chosen, recovers orphans.
    {
      const {ctx,p,errors}=await fresh();
      const ids=await p.evaluate(async()=>{
        const mk=(title,text,id)=>{const book=textToBook(text,title,id);return book};
        const b1=mk('Remove One','First book words here.','f:one.txt:10');
        const {id}=await saveBook(b1);
        const b2=mk('Remove Two','Second book words here.','f:two.txt:10');
        await saveBook(b2);
        S.vocab=[['w','w','g','First book words here.','Remove One','de:w>pt']];LS.set('vocab',S.vocab);
        buildLibrary();
        return id;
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
      // orphan body is recovered, interrupted reimport survives
      await p.evaluate(async()=>{
        await idb('readwrite',s=>s.put(textToBook('Orphan text survives.','Orphan book','orphan1'),'book:orphan1'));
        await idb('readwrite',s=>s.put(textToBook('Second orphan text.','Second orphan','orphan2'),'book:orphan2'));
      });
      await p.reload();await waitBoot(p);
      state=await p.evaluate(async()=>({lib:lib(),b1:await libraryBook('orphan1'),b2:await libraryBook('orphan2')}));
      const rec=state.lib.find(x=>x.id==='orphan1');
      assert.ok(rec,'unlisted text is listed again');assert.ok(/Recovered 2 books/.test(await p.locator('#notice-text').textContent()));
      assert.ok(state.b1&&state.b1.title==='Orphan book');
      assert.ok(state.b2,'both texts are kept');
      assert.ok(state.lib.some(x=>x.id==='orphan2'));
      assert.deepEqual(errors,[]);
      checks.push('book removal confirmed, words asked, unlisted books recovered');
      await ctx.close();
    }
    // 5. Delete everything: lists what goes, exports words, keeps analytics choice, wipes memory/tabs, resumes.
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(async()=>{
        window.__removedExt=[];window.chrome={storage:{local:{remove:async keys=>{window.__removedExt.push(...keys);sessionStorage.setItem('removedExt',JSON.stringify(window.__removedExt))}}}};
        localStorage.setItem('sr:analytics','false');localStorage.setItem('sr:anon','anon-1');
        localStorage.setItem('sr:backup:learned:1','raw');localStorage.setItem('sr:goal','2500');
        sessionStorage.setItem('wiped',(await saveBook(textToBook('Book to wipe','Wipe book','f:wipe.txt:9'))).id);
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
      assert.deepEqual(await p.evaluate(()=>JSON.parse(sessionStorage.getItem('removedExt'))),['extMode','extWpm']);
      const left=await p.evaluate(async()=>({
        keys:Object.keys(localStorage).filter(k=>k.startsWith('sr:')),
        analytics:localStorage.getItem('sr:analytics'),anon:localStorage.getItem('sr:anon'),
        vocab:S.vocab.length,learned:S.learned.size,book:await libraryBook(sessionStorage.getItem('wiped')),goal:LS.get('goal',1000),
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
      // The text is stored but the list refuses: the book counts as added, the list is reported and rebuilt.
      await p.evaluate(()=>{
        window.__realSet=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(k==='sr:library')throw new Error('quota');return window.__realSet.call(this,k,v)};
      });
      const failed=await p.evaluate(async()=>{
        const f=new File(['Half saved fail text.'],'half.txt');const r=await addBooks([f]);
        const bodyKeys=await idb('readonly',s=>s.getAllKeys());
        return {r,keys:bodyKeys.filter(k=>String(k).startsWith('book:')).length,notice:$('#notice-text').textContent,noticeOn:$('#notice').classList.contains('on')};
      });
      assert.equal(failed.r[0].status,'added');assert.ok(/library/.test(failed.notice),failed.notice);
      assert.equal(typeof failed.keys,'number');
      const halfBody=await p.evaluate(async()=>{const keys=await idb('readonly',s=>s.getAllKeys());let n=0;for(const k of keys){if(String(k).startsWith('book:')){const b=await idb('readonly',s=>s.get(k));if(b&&b.title==='half')n++}}return n});
      assert.equal(halfBody,1,'index failure preserves the body for recovery');
      await p.evaluate(()=>{Storage.prototype.setItem=window.__realSet});
      await p.locator('#notice-actions button',{hasText:'Try again'}).click();
      await p.waitForFunction(()=>lib().some(b=>b.title==='half')&&!/Not saved/.test($('#notice-text').textContent));
      // The text itself is refused: the book stays readable, says so, and Try again keeps the place and bookmarks.
      await p.evaluate(async()=>{
        const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=()=>{throw Error('full')};
        await addBooks([new File(['Only in memory for now.'],'late.txt')]);IDBObjectStore.prototype.put=put;
        S.i=2;show();await toggleBookmark();
      });
      assert.ok(/could not be saved/.test(await p.locator('#import-results').textContent()));
      await p.locator('#import-results button').click();
      await p.waitForFunction(()=>LS.get('pos:'+S.book.id,null)===2&&!S.book.temporary);
      assert.deepEqual(await p.evaluate(()=>[LS.get('marks:'+S.book.id,[]),listed(S.book.id),S.i]),[[2],true,2]);
      // export says download started, and old client toast was "File saved"
      await p.evaluate(()=>closeSheets());
      await p.evaluate(()=>{S.vocab=[['w','w','g','s','b','de:w>pt']]});
      await p.locator('#b-settings').click();
      const dl=p.waitForEvent('download');
      await p.locator('#b-export').click();
      await dl;
      const toast=await p.locator('#toast').textContent();
      assert.ok(/Download started/.test(toast)&&!/File saved/.test(toast),toast);
      checks.push('imports report each file, keep duplicates separate, retry with the place kept, honest export');
      await ctx.close();
    }
    // 8. Popup preferences: no write on open, failed save reverts both values, partial write rolls back.
    {
      const ctx=await browser.newContext({serviceWorkers:'block'});
      const p=await ctx.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
      await ctx.addInitScript(()=>{
        window.__lsWrites=0;window.__chromeWrites=0;
        const real=Storage.prototype.setItem;Storage.prototype.setItem=function(...a){window.__lsWrites++;return real.apply(this,a)};
        window.chrome={
          i18n:{getMessage:k=>k==='prefsFailed'?'Could not save your reading settings.':k,getUILanguage:()=> 'en'},
          commands:{getAll:async()=>[]},
          tabs:{query:async()=>[{}]},
          storage:{local:{set:async()=>{window.__chromeWrites++}}}
        };
      });
      await p.goto(base+'/chrome/popup.html');
      await p.waitForFunction(()=>document.getElementById('wpm-val')&&document.getElementById('wpm-val').textContent);
      assert.deepEqual(await p.evaluate(()=>[window.__lsWrites,window.__chromeWrites]),[0,0],'popup writes nothing on open');
      const initial=await p.locator('#wpm-val').textContent();
      // half of the local write fails: the first key is rolled back and the UI stays honest
      await p.evaluate(()=>{
        window.__realSet=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(k==='sr:extWpm')throw new Error('quota');return window.__realSet.call(this,k,v)};
      });
      await p.locator('#mode-rsvp').click();
      await p.waitForFunction(()=>!document.getElementById('prefs-error').hidden);
      let v=await p.evaluate(()=>({modePacer:document.getElementById('mode-pacer').classList.contains('active'),storedMode:localStorage.getItem('sr:extMode'),val:document.getElementById('wpm-val').textContent,err:document.getElementById('prefs-error').textContent}));
      assert.equal(v.modePacer,true,'failed save reverts the mode');assert.ok(v.storedMode===null||v.storedMode==='"pacer"',v.storedMode);
      assert.equal(v.val,initial);assert.ok(/Could not save/.test(v.err));
      await p.evaluate(()=>{Storage.prototype.setItem=window.__realSet});
      await p.locator('#wpm-up').click();
      await p.waitForFunction(()=>document.getElementById('prefs-error').hidden);
      assert.notEqual(await p.locator('#wpm-val').textContent(),initial);
      assert.ok(await p.evaluate(()=>window.__chromeWrites)>0,'successful change saves both places');
      // An earlier failed write cannot roll back a later click.
      await p.evaluate(()=>{
        let first=true;
        chrome.storage.local.set=async()=>{if(first){first=false;await new Promise(r=>setTimeout(r,50));throw Error('disk')}};
        document.querySelector('#mode-rsvp').click();
        document.querySelector('#mode-rsvp').click();
      });
      await p.waitForFunction(()=>document.querySelector('#mode-rsvp').classList.contains('active'));
      await p.waitForTimeout(100);
      assert.equal(await p.evaluate(()=>localStorage.getItem('sr:extMode')),'"rsvp"');
      // a wipe/epoch change in another tab stops the open popup from writing old prefs
      const cur=await p.locator('#wpm-val').textContent();
      await p.evaluate(()=>localStorage.setItem('sr:epoch','changed-elsewhere'));
      await p.locator('#wpm-up').click();
      await p.waitForFunction(()=>!document.getElementById('prefs-error').hidden);
      assert.equal(await p.locator('#wpm-val').textContent(),cur);
      assert.deepEqual(errors,[]);
      // A damaged goal must not make every past day count: the popup would never open again.
      for(const bad of ['0','-5','null','"x"']){
        const q=await ctx.newPage();q.setDefaultTimeout(8000);await q.goto(base+'/bundle.json');
        await q.evaluate(v=>localStorage.setItem('sr:goal',v),bad);
        await q.goto(base+'/chrome/popup.html',{timeout:8000});
        assert.match(await q.locator('#today').textContent({timeout:8000}),/1.?000$/,'goal '+bad);await q.close();
      }
      checks.push('popup preferences write nothing on open and roll back failed saves');
      await ctx.close();
    }
    // 9. Damage discovered after boot is announced, and an interrupted wipe survives a failing IndexedDB clear.
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(()=>localStorage.setItem('sr:marks:starter','{"bad":1}'));
      await p.evaluate(()=>LS.get('marks:starter',[]));
      await p.waitForFunction(()=>document.querySelector('#notice').classList.contains('on'),null,{polling:100});
      assert.ok(/could not be read/.test(await p.locator('#notice-text').textContent()));
      assert.ok(Object.keys(await p.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>k.startsWith('sr:backup:')).map(k=>[k,1])))).some(k=>k.includes('marks:starter')));
      assert.deepEqual(errors,[]);
      checks.push('damage found after boot is reported and backed up');
      await ctx.close();
    }
    {
      const ctx=await browser.newContext({serviceWorkers:'block'});
      await ctx.addInitScript(()=>{const real=IDBObjectStore.prototype.clear;IDBObjectStore.prototype.clear=function(){if(localStorage.getItem('test:failClear')==='1')throw new Error('IDB clear refused');return real.call(this)}});
      const p=await ctx.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
      await p.goto(base);await waitBoot(p);
      await p.evaluate(()=>{localStorage.setItem('sr:learned',JSON.stringify(['de:old']));localStorage.setItem('sr:goal','2500');localStorage.setItem('sr:wipe','1');localStorage.setItem('sr:epoch','pending');localStorage.setItem('test:failClear','1')});
      await p.reload();
      await p.waitForFunction(()=>!document.getElementById('splash-retry').classList.contains('hidden'),null,{polling:100});
      const msg=await p.locator('#splash-msg').textContent();
      assert.ok(/Could not start/.test(msg),msg);assert.ok(!/IDB clear refused/.test(msg),'no raw error');
      assert.equal(await p.evaluate(()=>localStorage.getItem('sr:wipe')),'1');
      await p.evaluate(()=>{localStorage.setItem('test:failClear','0')});
      await p.locator('#splash-retry').click();
      await waitBoot(p);
      const after=await p.evaluate(()=>({wipe:localStorage.getItem('sr:wipe'),learned:localStorage.getItem('sr:learned'),goal:LS.get('goal',1000),keys:Object.keys(localStorage).filter(k=>k==='sr:wipe'||k==='sr:learned')}));
      assert.equal(after.wipe,null);assert.equal(after.learned,null);assert.equal(after.goal,1000);assert.deepEqual(after.keys,[]);
      assert.deepEqual(errors,[]);
      checks.push('interrupted wipe with failing IndexedDB shows retry and finishes');
      await ctx.close();
    }
    // 10. Places saved before cleanup: shown converted, moved with the first write, never converted twice, at every refused step.
    for(const refuse of ['clean','pos','marks','clean2']){
      const {ctx,p,errors}=await fresh();
      const got=await p.evaluate(async refuse=>{
        const book=textToBook('One two three four five six seven.','Old book','f:old.txt:32');
        book.old2new=[0,0,1,2,3,4,5,6];const {id}=await saveBook(book);   // 3 -> 2, and a second conversion would give 1
        LS.set('pos:'+id,3);LS.set('marks:'+id,[3]);
        const set=Storage.prototype.setItem;let calls=0;
        Storage.prototype.setItem=function(k,v){
          if(refuse==='clean2'?k==='sr:clean:'+id&&v==='true':k==='sr:'+refuse+':'+id)throw Error('quota');
          return set.call(this,k,v);
        };
        await loadBook(await libraryBook(id));
        const shown=[S.i,[...S.bookmarks]],ok=await setBookmarkAt(4,true);
        await loadBook(await libraryBook(id));
        const again=[S.i,[...S.bookmarks]];
        Storage.prototype.setItem=set;
        const retried=await retryUnsaved();
        await loadBook(await libraryBook(id));
        return [shown,ok,again,retried,[S.i,S.bookmarks],[LS.get('pos:'+id),LS.get('marks:'+id),LS.get('clean:'+id,false)]];
      },refuse);
      assert.deepEqual(got,[[2,[2]],false,[2,[2]],true,[2,[2,4]],[2,[2,4],true]],refuse);
      assert.deepEqual(errors,[]);
      await ctx.close();
    }
    checks.push('places from before cleanup survive a refusal at every step and convert once');
    // 11. Removing a book deletes only its own cards, including cards saved by another tab.
    {
      const {ctx,p,errors}=await fresh();
      const out=await p.evaluate(async()=>{
        const b1=await saveBook(textToBook('First same title book.','Same title','f:a.txt:22'));
        const b2=await saveBook(textToBook('Second same title book.','Same title','f:b.txt:23'));
        LS.set('vocab',[['w1','w1','g','s','Same title','de:w1>pt',b1.id],['w2','w2','g','s','Same title','de:w2>pt',b2.id],['old','old','g','s','Same title','de:old>pt']]);
        await loadBook(await libraryBook(b2.id));
        await loadBook(await libraryBook(b1.id));
        const before=LS.get('vocab',[]).length;
        await removeBook(b1,true);
        return {id1:b1.id,id2:b2.id,before,stored:LS.get('vocab',[])};
      });
      assert.equal(out.before,3);
      assert.ok(!out.stored.some(v=>v[6]===out.id1),'own new card removed');
      assert.ok(out.stored.some(v=>v[6]===out.id2),'other book card with same title kept');
      assert.ok(out.stored.some(v=>v[0]==='old'),'old card without id kept when titles collide');
      assert.deepEqual(errors,[]);
      checks.push('remove book deletes only its own vocabulary cards');
      await ctx.close();
    }
    // 12. A tab from before a wipe cannot write old data back even after the marker is gone.
    {
      const {ctx,p,errors}=await fresh();
      const r=await p.evaluate(()=>{
        localStorage.setItem('sr:epoch','changed-epoch');
        return {ok:LS.set('learned',['de:old']),stored:localStorage.getItem('sr:learned')};
      });
      assert.equal(r.ok,false);assert.equal(r.stored,null);
      assert.deepEqual(errors,[]);
      checks.push('stale tab epoch cannot write deleted data back');
      await ctx.close();
    }
    // 13. Idle tab at an old/fresh timestamp cannot overwrite a newer reading position.
    {
      const {ctx}=await fresh();
      const a=await ctx.newPage(),b=await ctx.newPage();
      for(const p of [a,b]){await p.goto(base);await waitBoot(p)}
      await a.evaluate(()=>{S.i=50;S.shown=0;show(false);return save()});
      await a.waitForFunction(()=>LS.get('pos:starter',0)===50,null,{polling:100});
      await b.evaluate(()=>save());
      await a.waitForTimeout(200);
      assert.equal(await a.evaluate(()=>LS.get('pos:starter',0)),50,'idle tab must not clobber newer position');
      await ctx.close();
      checks.push('idle tab cannot overwrite a newer reading position');
    }
    // 14. Days are not lost when the page unloads while the Web Lock is held elsewhere.
    {
      const {ctx}=await fresh();
      const holder=await ctx.newPage();await holder.goto(base);await waitBoot(holder);
      const victim=await ctx.newPage();await victim.goto(base);await waitBoot(victim);
      await holder.evaluate(()=>{window.__release=null;window.__held=new Promise(r=>{navigator.locks.request('speedready-state',()=>new Promise(rel=>{window.__release=rel;r()}))})});
      await holder.waitForFunction(()=>window.__release!==null,null,{polling:50});
      await victim.evaluate(()=>{S.readNow=888;countRead()});
      await victim.waitForTimeout(100);
      await victim.close();
      await holder.evaluate(()=>{window.__release&&window.__release()});
      const check=await ctx.newPage();await check.goto(base);await waitBoot(check);
      await check.waitForFunction(()=>Object.values(LS.get('days',{})).reduce((x,y)=>x+y,0)===888,null,{polling:100});
      assert.equal(await check.evaluate(()=>Object.values(LS.get('days',{})).reduce((x,y)=>x+y,0)),888);
      await ctx.close();
      checks.push('reading days survive unload while the state lock waits');
    }
    // 15. Two tabs write to a book with places from before cleanup; a temporary book stores nothing.
    {
      const {ctx,p,errors}=await fresh();
      const id=await p.evaluate(async()=>{
        const book=textToBook('One two three four five six seven.','Twin book','f:twin.txt:32');
        book.old2new=[0,0,1,2,3,4,5,6];const {id}=await saveBook(book);
        LS.set('pos:'+id,3);LS.set('marks:'+id,[3]);return id;
      });
      const b=await ctx.newPage();await b.goto(base);await waitBoot(b);
      await Promise.all([[p,3],[b,5]].map(([tab,at])=>tab.evaluate(async([id,at])=>{await loadBook(await libraryBook(id));await setBookmarkAt(at,true)},[id,at])));
      assert.deepEqual(await p.evaluate(id=>[LS.get('pos:'+id),LS.get('marks:'+id).sort(),LS.get('clean:'+id,false)],id),[2,[2,3,5],true]);
      // Closing a tab has no lock, so it never converts: that could overwrite what another tab writes at that moment.
      assert.deepEqual(await p.evaluate(async id=>{
        await loadBook(await libraryBook(id));await save();
        LS.remove('clean:'+id);LS.set('pos:'+id,3);LS.set('marks:'+id,[3]);S.i=5;S.posAt=Date.now()+9;saveSync();
        return [LS.get('pos:'+id),LS.get('marks:'+id),LS.get('clean:'+id,false)];
      },id),[3,[3],false]);
      const temp=await p.evaluate(async()=>{
        const t=textToBook('Temporary book text here.','Temp','ext:ephemeral');t.temporary=true;
        await loadBook(t,0);S.wpm=444;S.i=2;show();await save();saveSync();
        return Object.keys(localStorage).filter(k=>k.includes('ext:ephemeral'));
      });
      assert.deepEqual(temp,[]);
      assert.deepEqual(errors,[]);
      await ctx.close();
      checks.push('two tabs convert old places once and temporary books store nothing');
    }
    // 16. A tab of the released version gives an old id to another text; closing right after opening; language retry.
    {
      const {ctx,p,errors}=await fresh();
      const put=(tab,text,places)=>tab.evaluate(async([text,places])=>{
        const b=textToBook(text,'Old','f:old.txt:18');if(places)b.old2new=[0,0,1,2,3];
        await idb('readwrite',s=>s.put(b,'book:'+b.id));LS.set('library',[{id:b.id,title:'Old',lang:'',n:b.words.length,fp:text}]);
        if(places){LS.set('pos:'+b.id,3);LS.set('marks:'+b.id,[3])}
      },[text,places]);
      await put(p,'one two three four',true);
      const closed=await p.evaluate(async()=>{
        await loadBook(await libraryBook('f:old.txt:18'));
        const converted=LS.get('clean:f:old.txt:18',false);
        S.i=4;show(false);S.wpm=403;clearTimeout(saveTimer);saveSync();
        return [converted,LS.get('pos:f:old.txt:18'),LS.get('marks:f:old.txt:18'),LS.get('prefs:f:old.txt:18',{}).wpm];
      });
      assert.deepEqual(closed,[true,4,[2],403],'an old book opens converted, so a tab closed right after a move keeps the place and settings');
      const lang=await p.evaluate(async()=>{
        const set=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='sr:library')throw Error('quota');return set.call(this,k,v)};
        const was=S.book.lang,first=(S.book.lang='fr',await saveLanguage(S.book));Storage.prototype.setItem=set;
        const second=await saveLanguage(S.book);return [was==='fr',first,second,lib()[0].lang,(await libraryBook(S.book.id)).lang];
      });
      assert.deepEqual(lang,[false,false,true,'fr','fr'],'a refused list entry does not count as a saved language');
      const other=await ctx.newPage();await other.goto(base);await waitBoot(other);
      await put(other,'five six seven eig');
      await p.waitForFunction(()=>S.book.temporary);
      const before=await p.evaluate(()=>JSON.stringify(Object.entries(localStorage).filter(([k])=>k.includes('old.txt'))));
      const after=await p.evaluate(async()=>{S.i=1;show();await save();await setBookmarkAt(1,true);saveSync();return JSON.stringify(Object.entries(localStorage).filter(([k])=>k.includes('old.txt')))});
      assert.equal(after,before,'the old tab writes nothing into the other text');
      assert.deepEqual(errors,[]);await ctx.close();
      checks.push('old ids: another text, an early close and a language retry are handled');
    }
    // 17. Partial delete marker failure cleans the marker and leaves the app writable.
    {
      const {ctx,p,errors}=await fresh();
      await p.evaluate(()=>{
        window.__realSet=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
          if(k==='sr:epoch')throw new Error('quota');
          return window.__realSet.call(this,k,v);
        };
      });
      await p.locator('#b-settings').click();await p.locator('#b-delete-all').click();await p.locator('#da-confirm').click();
      await p.waitForFunction(()=>document.querySelector('#notice').classList.contains('on'));
      const st=await p.evaluate(()=>({wipe:localStorage.getItem('sr:wipe'),epoch:localStorage.getItem('sr:epoch'),wiping:S.wiping,learned:localStorage.getItem('sr:learned')}));
      assert.equal(st.wipe,null);assert.equal(st.epoch,null);assert.equal(st.wiping,false);
      await p.evaluate(()=>{Storage.prototype.setItem=window.__realSet});
      assert.equal(await p.evaluate(()=>LS.set('learned',['de:still'])),true);
      assert.deepEqual(errors,[]);
      await ctx.close();
      checks.push('failed wipe marker cleans up and keeps storage writable');
    }
    console.log(JSON.stringify({checks},null,2));
  }finally{await browser.close();srv.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
