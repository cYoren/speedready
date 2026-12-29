const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
(async()=>{
  const root=path.resolve(__dirname,'..'),web=path.join(root,'web');
  const bundle=JSON.parse(fs.readFileSync(path.join(web,'bundle.json'),'utf8'));
  assert.equal(bundle.dict,'dict-de-pt.json.gz');
  assert.equal(fs.existsSync(path.join(web,'dict-de-pt.json')),false,'uncompressed dictionary must not ship');
  const raw=fs.readFileSync(path.join(web,bundle.dict));
  assert.deepEqual([...raw.subarray(0,2)],[0x1f,0x8b]);
  // same decompression path as the reader's unpack()/fetchJSON()
  const text=await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  const dict=JSON.parse(text);
  assert.equal(dict.src,'de');assert.equal(dict.tgt,'pt');
  assert.equal(dict.g.Buch,'livro');assert.equal(dict.o.ist[0],'é; está');
  // Android's asset merger unpacks .json.gz to .json, so the loader falls back to the plain name
  const plain=zlib.gunzipSync(raw);
  assert.equal(JSON.parse(new TextDecoder().decode(plain)).src,'de');

  // Exercise the actual fetchJSON() from web/index.html with controlled responses.
  const html=fs.readFileSync(path.join(web,'index.html'),'utf8');
  const unpackSrc=html.slice(html.indexOf('async function unpack(buf){'),html.indexOf('const dicts=new Map();'));
  const fetchSrc=html.slice(html.indexOf('async function fetchJSON(url,onProgress){'),html.indexOf('async function boot(){'));
  assert(unpackSrc.startsWith('async function unpack('),'unpack moved; update tests/dict_gz.cjs');
  assert(fetchSrc.startsWith('async function fetchJSON('),'fetchJSON moved; update tests/dict_gz.cjs');
  const withFetch=fetch=>new Function('fetch',unpackSrc+'\n'+fetchSrc+'\nreturn fetchJSON;')(fetch);
  const small=Buffer.from(JSON.stringify({src:'de',tgt:'pt'}));

  // .gz missing (404 from the Android and iOS asset handlers) falls back to the unpacked .json name.
  {
    const calls=[];
    const fetchJSON=withFetch(async url=>{
      calls.push(url);
      if(url==='dict.json.gz')return {ok:false,status:404};
      return {ok:true,status:200,headers:new Headers(),arrayBuffer:async()=>small};
    });
    const out=await fetchJSON('dict.json.gz');
    assert.deepEqual(calls,['dict.json.gz','dict.json']);
    assert.equal(out.src,'de');assert.equal(out.tgt,'pt');
  }
  // Status 0 (opaque local/custom scheme response) also falls back.
  {
    const calls=[];
    const fetchJSON=withFetch(async url=>{
      calls.push(url);
      if(url==='dict.json.gz')return {ok:false,status:0};
      return {ok:true,status:200,headers:new Headers(),arrayBuffer:async()=>small};
    });
    const out=await fetchJSON('dict.json.gz');
    assert.deepEqual(calls,['dict.json.gz','dict.json']);
    assert.equal(out.src,'de');
  }
  // Any other failure (forbidden, server error) must not be masked by the fallback.
  for(const status of [403,500]){
    const calls=[];
    const fetchJSON=withFetch(async url=>{calls.push(url);return {ok:false,status}});
    await assert.rejects(()=>fetchJSON('dict.json.gz'),new RegExp('dict\\.json\\.gz '+status));
    assert.deepEqual(calls,['dict.json.gz'],'status '+status+' must not fall back');
  }
  // A present .gz is fetched once and parsed through unpack().
  {
    const calls=[];
    const fetchJSON=withFetch(async url=>{calls.push(url);return {ok:true,status:200,headers:new Headers(),arrayBuffer:async()=>raw}});
    const out=await fetchJSON('dict.json.gz');
    assert.deepEqual(calls,['dict.json.gz']);
    assert.equal(out.g.Buch,'livro');
  }
  console.log('Compressed dictionary load checks passed');
})().catch(e=>{console.error(e);process.exitCode=1});
