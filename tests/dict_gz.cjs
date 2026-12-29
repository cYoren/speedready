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
  const html=fs.readFileSync(path.join(web,'index.html'),'utf8');
  assert(html.includes("if(!res.ok&&url.endsWith('.gz'))res=await fetch(url.slice(0,-3))"),'fetchJSON must fall back to the unpacked .json asset name');
  console.log('Compressed dictionary load checks passed');
})().catch(e=>{console.error(e);process.exitCode=1});
