// Public ebook downloads only. Never forward cookies, credentials, or arbitrary hosts.
const HOSTS=new Set(['www.gutenberg.org','gutenberg.org','standardebooks.org','www.openbookpublishers.com','openbookpublishers.com','books.openbookpublishers.com','cdn.openbookpublishers.com']);
const LIMIT=30*1024*1024;
const DEFAULT_TIMEOUT=45000;
const timeoutMs=()=>+process.env.BOOK_TIMEOUT_MS||DEFAULT_TIMEOUT;

const MESSAGES={
  invalid_request:'Invalid book request',
  method_not_allowed:'GET required',
  unsupported_source:'Unsupported book source',
  unsupported_format:'Use a direct EPUB, PDF or text download link',
  too_large:'Book exceeds 30 MB',
  empty_source:'The source returned an empty book',
  source_unavailable:'The source could not provide this book',
  download_failed:'The book download failed',
  incomplete_source:'The book download was incomplete',
  bad_redirect:'Unsupported source redirect',
  too_many_redirects:'Too many redirects',
  timeout:'The book download timed out',
  client_closed:'Client closed the connection',
  internal_error:'Internal error'
};
class BookError extends Error{
  constructor(code,status){super(MESSAGES[code]||code);this.name='BookError';this.code=code;this.status=status}
}
function allowed(value){
  let u;
  try{u=new URL(value)}catch{throw new BookError('invalid_request',400)}
  if(u.protocol!=='https:'||u.port||u.username||u.password||!HOSTS.has(u.hostname))throw new BookError('unsupported_source',400);
  return u;
}
function bookType(data,contentType){
  if(data.subarray(0,2).toString()==='PK')return 'application/epub+zip';
  if(data.subarray(0,5).toString()==='%PDF-')return 'application/pdf';
  if(contentType.startsWith('text/plain')&&!/^\s*<(?:!doctype|html)/i.test(data.toString()))return contentType;
  throw new BookError('unsupported_format',415);
}
function abortError(signal){
  if(signal&&signal.aborted){
    const reason=signal.reason;
    if(reason instanceof BookError)return reason;
    return new BookError('timeout',504);
  }
  return null;
}
async function download(value,onChunk,signal=AbortSignal.timeout(timeoutMs())){
  let u=allowed(value);
  for(let n=0;n<4;n++){
    let r;
    try{
      r=await fetch(u,{redirect:'manual',signal});
    }catch(e){
      throw abortError(signal)||new BookError('download_failed',502);
    }
    if([301,302,303,307,308].includes(r.status)){
      await r.body?.cancel().catch(()=>{});const location=r.headers.get('location');
      if(!location)throw new BookError('bad_redirect',502);
      try{u=allowed(new URL(location,u).href)}catch{throw new BookError('bad_redirect',502)}
      continue;
    }
    if(!r.ok){await r.body?.cancel().catch(()=>{});throw new BookError('source_unavailable',502)}
    if(!r.body)throw new BookError('empty_source',502);
    const cl=r.headers.get('content-length'),enc=(r.headers.get('content-encoding')||'').toLowerCase(),
      expected=cl&&/^\d+$/.test(cl)&&(!enc||enc==='identity')?Number(cl):null;
    if(expected!==null&&expected>LIMIT){await r.body?.cancel().catch(()=>{});throw new BookError('too_large',413)}
    const chunks=[];let size=0,head=Buffer.alloc(0),type;
    try{
      for await(const chunk of r.body){
        size+=chunk.length;if(size>LIMIT)throw new BookError('too_large',413);
        if(!type){
          head=Buffer.concat([head,chunk]);if(head.length<5)continue;
          type=bookType(head,r.headers.get('content-type')||'');
          if(onChunk)await onChunk(head,type);else chunks.push(head);head=Buffer.alloc(0);
        }else if(onChunk)await onChunk(chunk,type);else chunks.push(chunk);
      }
    }catch(e){
      throw abortError(signal)||(e instanceof BookError?e:new BookError('download_failed',502));
    }
    if(!type){
      if(!head.length)throw new BookError('empty_source',502);
      type=bookType(head,r.headers.get('content-type')||'');
      if(onChunk)await onChunk(head,type);else chunks.push(head);
    }
    if(expected!==null&&size!==expected)throw new BookError('incomplete_source',502);
    return {data:onChunk?null:Buffer.concat(chunks),type};
  }
  throw new BookError('too_many_redirects',502);
}
function sendError(res,err){
  if(res.headersSent){res.destroy();return}
  const e=err instanceof BookError?err:new BookError('internal_error',500);
  res.statusCode=e.status;
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.end(JSON.stringify({error:e.code}));
}
async function handler(req,res){
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method!=='GET'){
    res.setHeader('Allow','GET');res.statusCode=405;
    res.setHeader('Content-Type','application/json; charset=utf-8');
    return res.end(JSON.stringify({error:'method_not_allowed'}));
  }
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(new BookError('timeout',504)),timeoutMs());
  const onClose=()=>{if(!res.writableFinished)controller.abort(new BookError('client_closed',499))};
  res.on('close',onClose);
  try{
    const q=new URL(req.url,'https://speedready.invalid').searchParams,id=q.get('id');
    if(id!==null&&!/^[1-9]\d{0,6}$/.test(id))throw new BookError('invalid_request',400);
    if(id===null&&!q.get('url'))throw new BookError('invalid_request',400);
    const url=id?`https://www.gutenberg.org/ebooks/${id}.epub.noimages`:q.get('url');
    await download(url,async(chunk,type)=>{
      if(!res.headersSent){
        res.setHeader('Content-Type',type);
        res.setHeader('Content-Disposition','attachment; filename="book.'+(type.includes('epub')?'epub':type.includes('pdf')?'pdf':'txt')+'"');
        res.flushHeaders(); // Stream: buffered Vercel function responses are limited to 4.5 MB.
      }
      if(!res.write(chunk)){
        if(controller.signal.aborted||res.destroyed)throw controller.signal.aborted&&controller.signal.reason instanceof BookError?controller.signal.reason:new BookError('download_failed',502);
        await new Promise((resolve,reject)=>{
          const clean=()=>{res.off('drain',drain);res.off('close',close);controller.signal.removeEventListener('abort',aborted)};
          const drain=()=>{clean();resolve()};
          const close=()=>{clean();reject(new BookError('download_failed',502))};
          const aborted=()=>{clean();reject(controller.signal.reason instanceof BookError?controller.signal.reason:new BookError('timeout',504))};
          res.once('drain',drain);res.once('close',close);controller.signal.addEventListener('abort',aborted,{once:true});
          if(res.destroyed||controller.signal.aborted){clean();reject(controller.signal.reason instanceof BookError?controller.signal.reason:new BookError('download_failed',502))}
        });
      }
    },controller.signal);
    res.end();
  }catch(e){
    sendError(res,e);
  }finally{
    clearTimeout(timer);res.off('close',onClose);
  }
}
module.exports=handler;
module.exports.allowed=allowed;
module.exports.download=download;
module.exports.bookType=bookType;
module.exports.BookError=BookError;
