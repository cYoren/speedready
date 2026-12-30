// No live downloads: exercise production streaming and typed errors with controlled upstream responses.
const assert=require('node:assert/strict'),http=require('node:http'),handler=require('../api/book.js');
(async()=>{
 const original=global.fetch;let upstreamFinished=false,mode='large';
 const server=http.createServer(handler);await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 const base=`http://127.0.0.1:${server.address().port}`;
 const json=async r=>{const t=await r.text();try{return JSON.parse(t)}catch{return t}};
 global.fetch=async(url,opts={})=>{
  if(mode==='redirect')return new Response(null,{status:302,headers:{location:'https://localhost/private'}});
  if(mode==='latin')return new Response(Buffer.from([0x63,0x61,0x66,0xe9]),{headers:{'content-type':'text/plain; charset=iso-8859-1'}});
  if(mode==='empty')return new Response(null,{headers:{'content-type':'text/plain'}});
  if(mode==='html')return new Response('<!doctype html><html>error page</html>',{headers:{'content-type':'text/html'}});
  if(mode==='pdf')return new Response(new ReadableStream({start(c){c.enqueue(Buffer.from('%P'));c.enqueue(Buffer.from('DF-1.4'));c.close()}}));
  if(mode==='big')return new Response('PK',{headers:{'content-length':String(40*1024*1024),'content-type':'application/epub+zip'}});
  if(mode==='secret')return Promise.reject(new Error('secret internal host detail'));
  if(mode==='gzip'){
    const text='PK'+'gzip book text '.repeat(200);
    return new Response(text,{headers:{'content-type':'application/epub+zip','content-encoding':'gzip','content-length':'10'}});
  }
  if(mode==='midfail')return new Response(new ReadableStream({start(c){
    c.enqueue(Buffer.from('PK'+'x'.repeat(1024)));
    setTimeout(()=>c.error(new Error('upstream reset')),20);
  }}),{headers:{'content-type':'application/epub+zip'}});
  if(mode==='incomplete')return new Response(new ReadableStream({start(c){
    c.enqueue(Buffer.from('PK'+'x'.repeat(50)));c.close();
  }}),{headers:{'content-type':'application/epub+zip','content-length':'500'}});
  if(mode==='timeout')return new Promise((_,reject)=>{
    const abort=()=>reject(opts.signal?.reason||new Error('aborted'));
    if(opts.signal?.aborted)return abort();
    opts.signal?.addEventListener('abort',abort,{once:true});
  });
  let i=0;return new Response(new ReadableStream({async pull(c){
   await new Promise(ok=>setTimeout(ok,5));
   if(i===6){upstreamFinished=true;c.close();return}
   const bytes=Buffer.alloc(1024*1024);if(i===0)bytes.write('PK');i++;c.enqueue(bytes);
  }}),{headers:{'content-type':'application/epub+zip'}});
 };
 try{
  const r=await original(base+'/api/book?id=11');assert.equal(r.status,200);
  const reader=r.body.getReader(),first=await reader.read();assert(first.value.length);assert.equal(upstreamFinished,false,'Response must stream before upstream finishes');
  let size=first.value.length;for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length}
  assert.equal(size,6*1024*1024);console.log('6 MB download streamed before upstream completion');
  mode='latin';const latin=await original(base+'/api/book?id=11');assert.equal(latin.headers.get('content-type'),'text/plain; charset=iso-8859-1');
  assert.equal(require('../web/reading.js').decodeText(new Uint8Array(await latin.arrayBuffer()),latin.headers.get('content-type')),'café');
  mode='redirect';let res=await original(base+'/api/book?id=11');assert.equal(res.status,502);assert.deepEqual(await json(res),{error:'bad_redirect'});
  mode='empty';res=await original(base+'/api/book?id=11');assert.equal(res.status,502);assert.deepEqual(await json(res),{error:'empty_source'});
  mode='html';res=await original(base+'/api/book?id=11');assert.equal(res.status,415);assert.deepEqual(await json(res),{error:'unsupported_format'});
  mode='big';res=await original(base+'/api/book?id=11');assert.equal(res.status,413);assert.deepEqual(await json(res),{error:'too_large'});
  mode='secret';res=await original(base+'/api/book?id=11');assert.equal(res.status,502);const body=await res.text();assert.deepEqual(JSON.parse(body),{error:'download_failed'});assert.ok(!body.includes('secret'));
  res=await original(base+'/api/book?url=https://evil.example/b.epub');assert.equal(res.status,400);assert.deepEqual(await json(res),{error:'unsupported_source'});
  res=await original(base+'/api/book');assert.equal(res.status,400);assert.deepEqual(await json(res),{error:'invalid_request'});
  mode='pdf';const pdf=await original(base+'/api/book?id=11');assert.equal(pdf.headers.get('content-type'),'application/pdf');assert.equal(await pdf.text(),'%PDF-1.4');
  assert.equal((await original(base+'/api/book?id=')).status,400);
  res=await original(base+'/api/book?id=11',{method:'POST'});assert.equal(res.status,405);assert.equal(res.headers.get('allow'),'GET');assert.deepEqual(await json(res),{error:'method_not_allowed'});
  // Upstream failure after headers must abort the client response instead of ending it cleanly.
  mode='midfail';res=await original(base+'/api/book?id=11');assert.equal(res.status,200);
  await assert.rejects(async()=>{const rd=res.body.getReader();for(;;){const x=await rd.read();if(x.done)break}},'truncated download must not look complete');
  mode='incomplete';res=await original(base+'/api/book?id=11');
  await assert.rejects(async()=>{const rd=res.body.getReader();for(;;){const x=await rd.read();if(x.done)break}},'content-length mismatch must abort');
  mode='timeout';process.env.BOOK_TIMEOUT_MS='60';res=await original(base+'/api/book?id=11');delete process.env.BOOK_TIMEOUT_MS;
  assert.equal(res.status,504);assert.deepEqual(await json(res),{error:'timeout'});
  mode='gzip';res=await original(base+'/api/book?id=11');assert.equal(res.status,200);assert.ok((await res.text()).startsWith('PKgzip book text'));
  // A response whose socket is already gone when write() reports backpressure must settle, not hang.
  mode='large';
  const {EventEmitter}=require('node:events');
  class GoneRes extends EventEmitter{
    constructor(){super();this.headersSent=false;this.destroyed=false;this.writableFinished=false}
    setHeader(){} flushHeaders(){this.headersSent=true}
    write(){this.destroyed=true;return false}
    destroy(){this.destroyed=true} end(){this.writableFinished=true}
  }
  const gone=new GoneRes();
  await Promise.race([
    handler({method:'GET',url:'/api/book?id=11'},gone),
    new Promise((_,no)=>setTimeout(()=>no(new Error('handler hung after client disconnect')),1500)),
  ]);
  console.log('Typed errors, streaming bound, time limit, abrupt mid-stream failures and disconnected clients checked');
 }finally{global.fetch=original;await new Promise(ok=>server.close(ok))}
})().catch(e=>{console.error(e);process.exitCode=1});
