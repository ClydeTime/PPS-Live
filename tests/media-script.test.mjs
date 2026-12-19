import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const script=await readFile(new URL('../dist/pps-media.min.js',import.meta.url),'utf8');
const source=await readFile(new URL('../dist/pps.js',import.meta.url),'utf8');
const config=JSON.parse(source.match(/const HG_CONFIG=(.+);/)[1]);
const id='a'.repeat(32);
function run(path,upstream){
  const store=new Map([['hghub.playback',JSON.stringify([{id,url:'https://cdn.example.com/list.m3u8',format:'hls',headers:{},pluginId:'p',expires:Date.now()+60000}])]]);
  return new Promise(resolve=>{
    vm.runInNewContext(script,{
      $request:{url:'https://'+config.host+path,method:'GET',headers:{Range:'bytes=0-3'}},
      $persistentStore:{read:k=>store.get(k)??null,write:(v,k)=>{store.set(k,v);return true;}},
      $httpClient:{get:(options,callback)=>{const r=upstream(options.url);callback(null,{status:r.status,headers:r.headers},r.body);}},
      setTimeout,clearTimeout,console,$done:out=>resolve(out.response||{forward:out})
    });
  });
}
const vod='#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:6,\nseg1.ts\n#EXT-X-ENDLIST';
test('media script serves VOD playlist with private cache and rewritten URIs',async()=>{
  const r=await run('/media/'+id+'/root',()=>({status:200,headers:{},body:vod}));
  assert.equal(r.status,200);
  assert.equal(r.headers['Cache-Control'],'private, max-age=600');
  assert.match(r.body,new RegExp('/media/'+id+'/key\\?url='));
  assert.match(r.body,new RegExp('/media/'+id+'/segment\\?url='));
});
test('media script never caches live playlists',async()=>{
  const r=await run('/media/'+id+'/root',()=>({status:200,headers:{},body:'#EXTM3U\n#EXTINF:6,\nseg1.ts'}));
  assert.equal(r.headers['Cache-Control'],'no-store');
});
test('media script truncates 32-byte keys and caches them for an hour',async()=>{
  const r=await run('/media/'+id+'/key?url='+encodeURIComponent('https://cdn.example.com/key'),
    ()=>({status:200,headers:{'Content-Type':'application/octet-stream'},body:Uint8Array.from({length:32},(_,i)=>i)}));
  assert.equal(r.status,200);
  assert.equal(r.body.length,16);
  assert.equal(r.headers['Cache-Control'],'private, max-age=3600');
});
test('media script slices ranged segments and caches chunks',async()=>{
  const r=await run('/media/'+id+'/segment?url='+encodeURIComponent('https://cdn.example.com/seg1.ts'),
    ()=>({status:200,headers:{'Content-Type':'application/octet-stream'},body:new Uint8Array(100)}));
  assert.equal(r.status,206);
  assert.equal(r.body.length,4);
  assert.equal(r.headers['content-range'],'bytes 0-3/100');
  assert.equal(r.headers['Cache-Control'],'private, max-age=600');
});
test('media script rejects non-media paths and unknown sessions',async()=>{
  assert.equal((await run('/api/status',()=>{throw Error('no upstream');})).status,404);
  assert.equal((await run('/media/'+'b'.repeat(32)+'/root',()=>{throw Error('no upstream');})).status,404);
});
