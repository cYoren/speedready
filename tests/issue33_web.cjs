#!/usr/bin/env node
// Issue 33 web checks: dictionary/start failures with retry, usage statistics consent and id deletion.
// Run with PLAYWRIGHT_MODULE, CHROMIUM and a temporary browser profile.
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..','web');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.json':'application/json','.gz':'application/gzip'};
const srv=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://x');let f=u.pathname==='/'?'/index.html':u.pathname;
  if(f==='/sw.js'){res.statusCode=404;return res.end('')}
  const file=path.resolve(root,'.'+decodeURIComponent(f));
  if(!file.startsWith(root+path.sep)){res.statusCode=403;return res.end('')}
  fs.readFile(file,(e,d)=>{if(e){res.statusCode=404;return res.end('')}res.setHeader('Content-Type',mime[path.extname(f)]||'application/octet-stream');res.end(d)});
});
const waitBoot=async p=>{await p.locator('#splash').waitFor({state:'hidden',timeout:20000});await p.waitForFunction(()=>typeof S!=='undefined'&&S.book&&S.book.words.length>0)};
srv.listen(0,'127.0.0.1',async()=>{
  const base='http://127.0.0.1:'+srv.address().port;
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM||undefined});
  const checks=[];
  try{
    // 1. A bundled dictionary that fails is named with Try again; reading still starts.
    {
      const ctx=await browser.newContext({serviceWorkers:'block'});const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
      await p.goto(base);await waitBoot(p);
      await p.evaluate(()=>{localStorage.setItem('sr:native','"pt"');localStorage.setItem('sr:ui','"en"')});
      await p.route('**/dict-de-pt.json*',r=>r.fulfill({status:503,body:'unavailable'}));
      await p.reload();await waitBoot(p);
      const v=await p.evaluate(()=>({book:S.book.title,dict:S.dict,err:S.dictError,notice:$('#notice-text').textContent,on:$('#notice').classList.contains('on'),actions:[...document.querySelectorAll('#notice-actions button')].map(b=>b.textContent)}));
      assert.ok(v.book);assert.ok(v.err&&v.err.kind==='bundle');
      assert.ok(/DE→PT/.test(v.notice),v.notice);assert.ok(v.actions.some(t=>/Try again/.test(t)),v.actions);
      assert.equal(await p.locator('#splash-retry').isVisible(),false);
      await p.unroute('**/dict-de-pt.json*');
      await p.locator('#notice-actions button',{hasText:'Try again'}).first().click();
      await p.waitForFunction(()=>S.dict&&S.dict.src==='de'&&S.dict.tgt==='pt'&&!S.dictError);
      await p.waitForFunction(()=>!$('#notice').classList.contains('on'));
      assert.deepEqual(errs,[]);
      checks.push('bundled dictionary failure is named with retry and recovers');
      await ctx.close();
    }
    // 2. Start failure never strands the splash: calm message, retry works after the cause clears.
    {
      const ctx=await browser.newContext({serviceWorkers:'block'});const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
      await p.route('**/bundle.json',r=>r.fulfill({status:500,body:'no'}));
      await p.goto(base);
      await p.waitForFunction(()=>!$('#splash-retry').classList.contains('hidden'));
      const msg=await p.locator('#splash-msg').textContent();
      assert.ok(/Could not start/.test(msg),msg);assert.ok(!/bundle\.json|500/.test(msg),'raw error not shown');
      await p.unroute('**/bundle.json');
      await p.locator('#splash-retry').click();
      await waitBoot(p);
      assert.deepEqual(errs,[]);
      checks.push('start failure shows calm message and retry recovers');
      await ctx.close();
    }
    // 3. Usage analytics: on by default, off sends nothing and deletes id, on creates new id, unreadable is off.
    {
      const ctx=await browser.newContext({serviceWorkers:'block'});const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
      const sent=[];
      await p.route('https://us.i.posthog.com/batch/',async r=>{try{sent.push(JSON.parse(r.request().postData()||'{}'))}catch{}await r.fulfill({status:200,body:'{}'})});
      await p.goto(base);await waitBoot(p);
      await p.waitForFunction(()=>!!localStorage.getItem('sr:anon'));
      for(let i=0;i<100&&!sent.length;i++)await p.waitForTimeout(20);
      assert.ok(sent.length>=1,'app opened event is sent by default');
      const firstId=await p.evaluate(()=>localStorage.getItem('sr:anon'));
      await p.locator('#b-settings').click();
      const before=sent.length;
      await p.locator('#t-analytics').click();   // on -> off
      await p.waitForFunction(()=>localStorage.getItem('sr:analytics')==='false');
      const afterOff=await p.evaluate(()=>({anon:localStorage.getItem('sr:anon'),cls:$('#t-analytics').classList.contains('on')}));
      assert.equal(afterOff.anon,null,'anonymous id deleted when switched off');assert.equal(afterOff.cls,false);
      await p.evaluate(()=>PostHog.track('app_opened'));
      await p.waitForTimeout(250);
      assert.equal(sent.length,before,'switching off sends nothing, not even a last event');
      assert.ok(!sent.flatMap(b=>b.batch||[]).some(e=>e.event==='settings_analytics_opt_out'));
      await p.locator('#t-analytics').click();   // off -> on
      await p.waitForFunction(()=>localStorage.getItem('sr:analytics')==='true');
      await p.evaluate(()=>PostHog.track('app_opened'));
      await p.waitForTimeout(250);
      const last=sent[sent.length-1];assert.ok(last&&last.batch&&last.batch[0].event==='app_opened');
      assert.notEqual(last.batch[0].distinct_id,firstId,'on again creates a new anonymous id');
      // unreadable choice counts as off, not never chosen
      await p.evaluate(()=>localStorage.setItem('sr:analytics','garbage'));
      await p.reload();await waitBoot(p);
      const bad=await p.evaluate(()=>({on:PostHog.on(),choice:PostHog.choice(),cls:$('#t-analytics').classList.contains('on'),anon:localStorage.getItem('sr:anon')}));
      assert.equal(bad.choice,'unreadable');assert.equal(bad.on,false);assert.equal(bad.cls,false);assert.equal(bad.anon,null);
      const n=sent.length;await p.evaluate(()=>PostHog.track('app_opened'));await p.waitForTimeout(200);
      assert.equal(sent.length,n,'unreadable choice sends nothing');
      assert.deepEqual(errs,[]);
      checks.push('analytics default on, off deletes id with no event, on creates new id, unreadable is off');
      await ctx.close();
    }
    // 4. PostHog writes respect the wipe epoch guard (a stale tab cannot recreate the usage id).
    {
      const ctx=await browser.newContext({serviceWorkers:'block'});const p=await ctx.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
      const sent4=[];
      await p.route('https://us.i.posthog.com/batch/',r=>{sent4.push(r.request().postData());return r.fulfill({status:200,body:'{}'})});
      await p.goto(base);await waitBoot(p);
      await p.waitForFunction(()=>!!localStorage.getItem('sr:anon'));
      for(let i=0;i<100&&!sent4.length;i++)await p.waitForTimeout(20);
      const beforeSent=sent4.length;
      const r=await p.evaluate(()=>{
        localStorage.removeItem('sr:anon');localStorage.setItem('sr:epoch','changed-elsewhere');
        PostHog.track('app_opened');
        return {anon:localStorage.getItem('sr:anon'),choice:localStorage.getItem('sr:analytics'),on:PostHog.on()};
      });
      await p.waitForTimeout(200);
      assert.equal(r.on,false);assert.equal(r.anon,null,'stale tab cannot recreate usage id after epoch change');assert.equal(r.choice,null);
      assert.equal(sent4.length,beforeSent,'stale tab sends no event after epoch change');
      assert.deepEqual(errors,[]);
      checks.push('PostHog stops events and id writes after a wipe epoch change');
      await ctx.close();
    }
    // Another language pair: damaged files are refused and never kept, and a late failure does not follow the reader.
    {
      const ctx=await browser.newContext({serviceWorkers:'block'});const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
      await p.addInitScript(()=>{if(!localStorage.getItem('sr:native')){localStorage.setItem('sr:native','"pt"');localStorage.setItem('sr:ui','"en"')}});
      let body='{}',hits=0,hold=null;
      await ctx.route('**/dict-fr-pt.json*',async r=>{hits++;if(hold)await hold;return r.fulfill(body?{body,headers:{'access-control-allow-origin':'*'}}:{status:503,body:''})});
      await p.goto(base);await waitBoot(p);
      const openFrench=()=>p.evaluate(()=>loadBook(textToBook('Le chat dort bien.','French','t:fr','fr')));
      for(const bad of ['{}','{"src":"fr","tgt":"pt"}','{"src":"de","tgt":"pt","g":{},"f":{},"o":{}}','{"src":"fr","tgt":"pt","g":[],"f":[],"o":[]}']){
        body=bad;const before=hits;await openFrench();
        await p.waitForFunction(()=>S.dictError?.pair==='FR→PT');
        assert.equal(hits,before+1);
        assert.deepEqual(await p.evaluate(async()=>[pairPending(),/FR→PT/.test(noMarks()),(await idb('readonly',s=>s.getAllKeys())).filter(k=>String(k).startsWith('fr-pt')).length]),[false,true,0],bad);
        await p.evaluate(async()=>loadBook(await starterBook()));
        await p.waitForFunction(()=>!S.dictError&&S.dict.src==='de');
      }
      let release;hold=new Promise(r=>release=r);body='';const before=hits;
      await openFrench();while(hits===before)await p.waitForTimeout(20);
      await p.evaluate(async()=>loadBook(await starterBook()));release();hold=null;await p.waitForTimeout(300);
      assert.deepEqual(await p.evaluate(()=>[S.dictError??null,$('#notice').classList.contains('on')]),[null,false],'a late failure of another book is not shown');
      body='{"src":"fr","tgt":"pt","g":{"chat":"gato"},"f":{},"o":{}}';await openFrench();
      await p.waitForFunction(()=>S.dict.src==='fr'&&glossOf('chat')[0]==='gato');
      // The same for Try again of the bundled dictionary: another book's failure stays on screen.
      await p.evaluate(async()=>loadBook(await starterBook()));
      let go;const gate=new Promise(r=>go=r);
      await p.route('**/dict-de-pt.json*',async r=>{await gate;return r.fulfill({status:503,body:''})});
      await p.evaluate(()=>{dicts.clear();S.dictError={kind:'bundle',src:'de',tgt:'pt',pair:'DE→PT'};window.retried=retryDict()});
      await p.evaluate(async()=>idb('readwrite',s=>s.clear()));body='';await openFrench();
      await p.waitForFunction(()=>S.dictError?.pair==='FR→PT');go();await p.evaluate(()=>window.retried);
      assert.deepEqual(await p.evaluate(()=>[S.dictError.pair,/FR→PT/.test($('#notice-text').textContent)]),['FR→PT',true]);
      assert.deepEqual(errs,[]);checks.push('damaged and late dictionaries are refused, named and loaded again');
      // The statistics switch shows the choice made in another tab.
      const q=await ctx.newPage();await q.goto(base);await waitBoot(q);
      for(const on of [false,true]){
        await p.evaluate(()=>$('#t-analytics').onclick({target:$('#t-analytics')}));
        await q.waitForFunction(on=>$('#t-analytics').classList.contains('on')===on&&$('#t-analytics').getAttribute('aria-checked')===String(on),on);
      }
      checks.push('the statistics switch follows another tab');
      await ctx.close();
    }
    console.log(JSON.stringify({checks},null,2));
  }catch(e){console.error(e);process.exitCode=1}finally{await browser.close();srv.close()}
});
