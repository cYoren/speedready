#!/usr/bin/env node
// Random test of the one rule in web/index.html ("THE RULE"): the stored text is the book, only the reader deletes it.
// Two tabs import, open, move, bookmark and remove books at the same time, while storage refuses writes and tabs die in
// the middle of an operation. After each run a new tab must start, and hold everything that was reported as saved.
//   PLAYWRIGHT_MODULE=... CHROMIUM=... [SEED=n] [SECONDS=40] node tests/library_random.cjs
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=process.env.WEB_ROOT||path.resolve(__dirname,'..','web'),mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.json':'application/json','.gz':'application/gzip'};
const rng=seed=>()=>{seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296};
// Two names, and for each name two different texts of the same length: same file name and size, different book.
// Cleaning joins the broken line, so places saved before cleanup have to be converted.
const text=c=>Array.from({length:12},(_,i)=>`Para ${c}${i} has a bro-\n\nken line and ends here.`).join('\n\n');
const FILES=['A','B','C','D'].map((c,i)=>({name:i<2?'one.txt':'two.txt',text:text(c)}));

const {dict,starter}=JSON.parse(fs.readFileSync(path.join(root,'bundle.json')));
const SMALL={['/'+dict]:{src:'de',tgt:'pt',o:{},f:{},g:{}},['/'+starter]:{title:'Starter',lang:'de',words:'Ein kurzes Buch zum Anfang.'.split(' '),para:[0],chapters:[]}};

// Runs in the page before its own scripts: faults with their own random source, and death after a number of storage calls.
function faults(){
  const f=window.__f={ls:0,idb:0,die:Infinity,seed:1};
  const roll=p=>{f.seed=f.seed*16807%2147483647;return f.seed/2147483647<p};
  const guard=(proto,name,kind)=>{
    const real=proto[name];
    proto[name]=function(...a){
      if(kind==='ls'&&!String(a[0]).startsWith('sr:'))return real.apply(this,a);
      if(--f.die<0||roll(f[kind]))throw new Error('refused '+name);
      const q=real.apply(this,a);
      if(kind==='idb'&&this.transaction.mode==='readwrite'&&roll(f.idb))this.transaction.abort();   // accepted, then lost
      return q;
    };
  };
  guard(Storage.prototype,'setItem','ls');
  for(const n of ['put','delete','get','getKey','getAllKeys'])guard(IDBObjectStore.prototype,n,'idb');
}
// One reader action in a page. Reports the book it touched and whether the app claimed success.
async function act({op,file,n,words}){
  const key=b=>b.words.join(' '),mine=()=>({book:key(S.book),temp:!!S.book.temporary||S.book.id==='starter'});
  if(op==='import'){
    const files=file.map(f=>new File([f.text],f.name)),res=await addBooks(files);closeSheets();
    return {op,added:res.map(r=>r.status==='added'),books:files.map((f,i)=>key(textToBook(file[i].text,'t','t')))};
  }
  if(op==='open'){
    const b=lib()[n%(lib().length||1)];if(!b)return {op};
    const book=await libraryBook(b.id).catch(()=>null);if(!book)return {op};
    await loadBook(book);return {op,at:S.i,...mine()};
  }
  if(op==='move'){
    const before=mine(),was=S.i,i=S.i=n%S.book.words.length;show(false);const ok=await save();
    return {op,i,ok:ok&&i!==was,...before,temp:before.temp||mine().temp};
  }
  if(op==='mark'){
    const book=S.book,before=mine(),adding=!S.bookmarks.includes(n);
    const ok=await setBookmarkAt(n,adding,false,book);
    return {op,n,adding,ok,...before,temp:before.temp||!!book.temporary};
  }
  if(op==='remove'){
    // Half of the dialogs were opened earlier: by now the book may be gone, and other books may have come in.
    const b=words&&window.__asked||lib()[n%(lib().length||1)];window.__asked=lib()[(n+1)%(lib().length||1)];if(!b)return {op};
    const went=await removeBook(b,words),still=lib().some(x=>x.id===b.id);
    return {op,id:b.id,done:went&&!still};
  }
}
async function run(browser,base,seed){
  const R=rng(seed),pick=a=>a[Math.floor(R()*a.length)],log=[],errors=[];
  const ctx=await browser.newContext({serviceWorkers:'block'});await ctx.addInitScript(faults);
  const model=new Map();   // text -> {here: true|false|null(unknown), marks: Map(place -> same), at: Set of allowed places}
  const M=t=>{if(!model.has(t))model.set(t,{here:false,marks:new Map(),at:new Set([null])});return model.get(t)};
  const open=async f=>{
    const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));
    if(f)await p.addInitScript(f=>Object.assign(window.__f,f),f);
    await p.goto(base);
    await p.waitForFunction(()=>typeof S!=='undefined'&&S.book&&document.querySelector('#splash').classList.contains('hidden'),null,{timeout:30000,polling:20});
    if(f)await p.evaluate(()=>Object.assign(window.__f,{ls:0,idb:0,die:Infinity}));
    return p;
  };
  const forget=m=>{for(const k of m.marks.keys())m.marks.set(k,null);m.at=null};
  // Known limit: a tab that closes has no lock, so its last place can land milliseconds after another tab removed the book.
  const late=new Set();
  const texts=new Map();   // id -> the one text it ever meant
  const seen=async p=>{
    const now=await p.evaluate(async()=>{
      Object.assign(window.__f,{ls:0,idb:0,die:Infinity});
      const out=[];for(const k of await idb('readonly',s=>s.getAllKeys()))if(String(k).startsWith('book:')){const b=await libraryBook(k.slice(5));if(b)out.push([b.id,b.words.join(' ')])}
      return out;
    });
    for(const [id,t] of now){assert.equal(texts.get(id)??t,t,'an id never changes its text: '+id);texts.set(id,t)}
  };
  const learn=(r,unsure)=>{   // unsure: the tab died, or the other tab removed books at the same moment
    if(!r)return;
    if(r.op==='import')r.books.forEach((t,i)=>{const m=M(t);if(r.added?.[i]&&!unsure)m.here=true;else if(!m.here)m.here=null});
    if(!r.book||r.op==='open')return;
    const m=M(r.book);
    if(r.op==='remove'){
      if(r.done&&!unsure)Object.assign(m,{here:false,marks:new Map(),at:new Set([null])});
      else{m.here=null;forget(m)}
    }
    if(r.temp)return;
    if(r.op==='mark')m.marks.set(r.n,r.ok&&!unsure?r.adding:null);
    // Staying where the tab already was is not a move: a newer place from the other tab keeps counting.
    if(r.op==='move'&&m.at){if(r.ok&&!unsure)m.at=new Set([r.i]);else m.at.add(r.i)}
  };
  try{
    // The state the released version leaves: list entries with its fields, one book with places that count raw words.
    let p=await open();
    const old=await p.evaluate(async file=>{
      const b=textToBook(file.text,'one','f:one.txt:'+file.text.length,'en');await idb('readwrite',s=>s.put(b,'book:'+b.id));
      const put=(k,v)=>localStorage.setItem('sr:'+k,JSON.stringify(v));
      put('library',[{id:b.id,title:b.title,lang:b.lang,n:b.words.length,fp:b.words.slice(0,40).join(' ')}]);
      put('pos:'+b.id,31);put('marks:'+b.id,[7,52]);put('prefs:'+b.id,{wpm:310,mode:'pacer',gloss:true,tts:false});put('lastBook',b.id);
      return {text:b.words.join(' '),at:b.old2new[31],marks:[7,52].map(i=>b.old2new[i])};
    },FILES[0]);
    Object.assign(M(old.text),{here:true,at:new Set([old.at]),marks:new Map(old.marks.map(k=>[k,true]))});
    await p.close();
    const tabs=[await open(),await open()];await seen(tabs[0]);
    const action=()=>{
      const op=pick(['import','import','import','open','open','move','move','move','move','mark','mark','mark','mark','remove']);
      return {op,n:Math.floor(R()*70),words:R()<.5,file:R()<.3?[pick(FILES),pick(FILES)]:[pick(FILES)]};
    };
    const steps=R()<.4?2:20;   // short runs check the released book before later actions move or remove it
    for(let step=0;step<steps;step++){
      const bad=R()<.45;
      let plan=[0,1].filter(()=>R()<.75).map(t=>({t,a:action(),die:R()<.25?Math.floor(R()*7):null}));
      // The first write to the released book also converts its places: often die in the middle of that.
      if(!step&&R()<.6)plan=[{t:0,a:{...action(),op:'mark'},die:Math.floor(R()*7)}];
      const f=()=>({ls:bad?pick([0,.4,1]):0,idb:bad?pick([0,.3,1]):0,seed:1+Math.floor(R()*1e9)});
      log.push(...plan.map(x=>`${step} tab${x.t} ${x.a.op} ${x.a.op==='import'?x.a.file.map(y=>y.text[5]):x.a.n}${x.die===null?'':' dies after '+x.die}${bad?' (faults)':''}`));
      const results=await Promise.all(plan.map(async x=>{
        const tab=tabs[x.t];
        await tab.evaluate(f=>Object.assign(window.__f,f),{...f(),die:x.die??Infinity});
        if(x.die===null)return tab.evaluate(act,x.a);
        // Death: from the chosen call on, nothing reaches storage any more. Then the tab is gone.
        const r=await tab.evaluate(act,x.a);await tab.close();tabs[x.t]=null;return {...r,ok:false,done:false,died:true};
      }));
      const removing=results.some(r=>r.op==='remove'),both=results.length>1;
      for(const r of results)if(r.op==='remove'&&r.id){
        r.book=texts.get(r.id);r.blind=!r.book;
        if(results.some(x=>x!==r&&x.died))late.add(r.id);
      }
      // The removal is learned last: whatever else happened to that book in the same moment stays unknown.
      results.sort((a,b)=>(a.op==='remove')-(b.op==='remove'));
      for(const r of results){
        const overlap=both&&removing||r.died;
        if(both&&r.op!=='remove'&&!removing&&results.every(x=>x.op===r.op&&x.book===r.book)&&r.op!=='import'){
          if(r.op==='mark'&&results[0].n!==results[1].n){learn(r,r.died);continue}
          if(r.op==='move'){const m=M(r.book);if(!r.temp&&m.at){m.at=new Set([...(results.some(x=>x.ok&&!x.temp)?[]:m.at),...results.filter(x=>!x.temp).map(x=>x.i)])}continue}
          learn(r,true);continue;
        }
        learn(r,overlap);
        if(r.op==='remove'&&r.blind)for(const m of model.values()){m.here=null;forget(m)}
      }
      // A removal that was cut short leaves the book in the list, where it can be finished. It never hides a stored text.
      // (An import in the same step may have stored that text again, and its refused list entry waits for a retry.)
      const cut=!results.some(r=>r.op==='import')&&results.find(r=>r.died&&r.op==='remove'&&r.id),alive=tabs.find(Boolean);
      if(cut&&alive)assert.ok(await alive.evaluate(async id=>{
        Object.assign(window.__f,{ls:0,idb:0,die:Infinity});return withStateLock(async()=>listed(id)||!await libraryBook(id));
      },cut.id),'an interrupted removal hides a stored book');
      for(const t of [0,1]){
        if(!tabs[t])tabs[t]=await open(R()<.5?f():null);   // the app starts, also while storage refuses
        else{
          // Working storage again: Try again succeeds every time.
          await tabs[t].evaluate(()=>Object.assign(window.__f,{ls:0,idb:0,die:Infinity}));
          const left=await tabs[t].evaluate(async()=>{const n=unsaved.size;return n&&!await retryUnsaved()?[...unsaved.keys()]:[]});
          assert.deepEqual(left,[],'a retry with working storage must succeed');
        }
      }
      await seen(tabs[0]);
    }
    for(const t of tabs)await t.close({runBeforeUnload:false});
    p=await open();
    const end=await p.evaluate(async()=>{
      const keys=(await idb('readonly',s=>s.getAllKeys())).filter(k=>String(k).startsWith('book:')),bodies=[];
      for(const k of keys){const b=await libraryBook(k.slice(5)),at=storedPlaces(b);bodies.push({id:b.id,key:k,text:b.words.join(' '),...at})}
      return {bodies,list:lib().map(b=>b.id),own:Object.keys(localStorage).map(k=>k.match(/^sr:(?:pos|marks|prefs|clean):(.*?)(?::at)?$/)?.[1]).filter(Boolean),
        damaged:Object.keys(localStorage).filter(k=>k.startsWith('sr:backup:'))};
    });
    assert.equal(new Set(end.list).size,end.list.length,'a book is listed once');
    assert.equal(new Set(end.bodies.map(b=>b.text)).size,end.bodies.length,'a text is stored once');
    for(const b of end.bodies){assert.equal('book:'+b.id,b.key);assert.ok(end.list.includes(b.id),'every stored text is listed')}
    for(const id of end.own)assert.ok(id==='starter'||late.has(id)||end.list.includes(id),'nothing is left of a removed book: '+id);
    assert.deepEqual(end.damaged,[],'the app never damages its own data');
    let books=0,marks=0,places=0;
    for(const [t,m] of model){
      const b=end.bodies.find(x=>x.text===t);
      if(m.here===true){assert.ok(b,'saved book is lost: '+t.slice(0,9));books++}
      if(m.here===false)assert.ok(!b,'removed book is back: '+t.slice(0,9));
      if(!b||m.here!==true)continue;
      for(const [k,v] of m.marks)if(v!==null){assert.equal(b.marks.includes(k),v,`bookmark ${k} of ${t.slice(0,9)} should be ${v}, has ${b.marks}`);marks++}
      if(m.at){assert.ok(m.at.has(b.pos),`place of ${t.slice(0,9)} is ${b.pos}, saved ${[...m.at]}`);places++}
    }
    assert.deepEqual(errors,[]);
    return {books,marks,places};
  }catch(e){throw new Error(`seed ${seed}: ${e.message}\n${log.join('\n')}`)}
  finally{await ctx.close()}
}
(async()=>{
  const srv=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://x').pathname,file=path.join(root,path.normalize(u==='/'?'/index.html':u));
    if(SMALL[u]){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(SMALL[u]))}   // quick starts
    fs.readFile(u==='/sw.js'?'':file,(e,d)=>{if(e){res.statusCode=404;return res.end()}res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');res.end(d)});
  });
  await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));
  const base='http://127.0.0.1:'+srv.address().port,browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM||undefined});
  const total={runs:0,books:0,marks:0,places:0},until=Date.now()+1000*(process.env.SECONDS||40);
  let seed=+process.env.SEED||Math.floor(Math.random()*1e9),failed=null;
  try{
    if(process.env.SEED)console.log(await run(browser,base,seed));
    else await Promise.all([1,2,3].map(async()=>{
      while(Date.now()<until&&!failed)try{
        const r=await run(browser,base,seed++);total.runs++;for(const k in r)total[k]+=r[k];
      }catch(e){failed=failed||e}
    }));
  }finally{await browser.close();srv.close()}
  if(failed)throw failed;
  console.log(JSON.stringify(total));
  if(!process.env.SEED)for(const k in total)assert.ok(total[k]>0,k+' was never checked');
})().catch(e=>{console.error(e);process.exitCode=1});
