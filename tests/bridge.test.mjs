import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../dist/hghub.js',import.meta.url),'utf8');
const config=JSON.parse(source.match(/const HG_CONFIG=(.+);/)[1]);
function request(path,{body,headers={},loon=false,upstream,binaryBody=false}={}){
  let calls=0;
  return new Promise(resolve=>{
    const context={$request:{url:'https://'+config.host+path,method:body===undefined?'GET':'POST',headers:{'X-HG-Token':config.token,...headers},body:body===undefined?undefined:binaryBody?new TextEncoder().encode(JSON.stringify(body)):JSON.stringify(body)},$persistentStore:{read:()=>null,write:()=>true},setTimeout,clearTimeout,$httpClient:{get:(options,callback)=>{calls++;upstream?.(options);callback(null,{status:302,headers:{Location:'https://blocked.example/','Set-Cookie':'secret'}},'');}},$done:r=>resolve({...r,calls})};
    if(loon)context.$loon={};vm.runInNewContext(source,context);
  });
}
test('embedded page and assets are returned without upstream traffic',async()=>{for(const p of ['/','/app.js','/worker.js','/style.css']){const r=await request(p);assert.equal(r.response.status,200);assert.equal(r.calls,0);assert.ok(r.response.body.length>100);}});
test('entry page revalidates while versioned assets are immutable and unversioned assets revalidate by ETag',async()=>{
  const entry=await request('/');
  assert.equal(entry.response.headers['Cache-Control'],'no-store');
  const versioned=await request('/app.js?v='+config.build);
  assert.equal(versioned.response.headers['Cache-Control'],'public, max-age=31536000, immutable');
  const plain=await request('/style.css');
  assert.equal(plain.response.headers['Cache-Control'],'no-cache');
  const etag=plain.response.headers.ETag;
  assert.ok(etag);
  const revalidated=await request('/style.css',{headers:{'If-None-Match':etag}});
  assert.equal(revalidated.response.status,304);
  assert.equal(revalidated.response.body,'');
  const api=await request('/api/status');
  assert.equal(api.response.headers['Cache-Control'],'no-store');
});
test('token and origin block cross-origin bridge access',async()=>{for(const headers of [{'X-HG-Token':'bad'},{Origin:'https://evil.example'}]){const r=await request('/api/fetch',{body:{url:'https://raw.githubusercontent.com/a'},headers});assert.equal(r.response.status,403);assert.equal(r.calls,0);}});
test('rejects HTTP, private addresses, credentials, deceptive hosts',async()=>{for(const url of ['http://raw.githubusercontent.com/a','https://127.0.0.1','https://[::1]/','https://0x7f000001/','https://2130706433/','https://printer.local/','https://name.internal/','https://pps.com/','https://raw.githubusercontent.com@evil.example/a','https://raw.githubusercontent.com\\@evil.example/a']){const r=await request('/api/fetch',{body:{url}});assert.equal(r.response.status,400,url);assert.equal(r.calls,0);}});
test('Surge uses seconds; Loon milliseconds; redirect/cookie handling disabled',async()=>{for(const loon of [false,true]){const r=await request('/api/fetch',{loon,body:{url:'https://raw.githubusercontent.com/a',timeoutMs:3000,headers:{Host:'evil','Content-Length':'1',Referer:'https://example.com'}},upstream:o=>{assert.equal(o.timeout,loon?3000:3);assert.equal(o['auto-redirect'],false);assert.equal(o['auto-cookie'],false);assert.equal(o.headers.Host,undefined);assert.equal(o.headers.Referer,'https://example.com');}});const data=JSON.parse(r.response.body);assert.equal(data.status,302);assert.equal(data.headers.location,'https://blocked.example/');assert.equal(data.headers['set-cookie'],undefined);}});
test('unknown routes and methods do not fall through to network',async()=>{assert.equal((await request('/absent')).response.status,404);assert.equal((await request('/api/fetch')).response.status,405);});
test('binary-body-mode request bytes are decoded as UTF-8 JSON',async()=>{
  const r=await request('/api/fetch',{binaryBody:true,body:{url:'https://raw.githubusercontent.com/中文路径'}});
  assert.equal(r.response.status,200);assert.equal(r.calls,1);
});

for(const variant of ['source','min']) for(const app of ['Surge','Loon','Shadowrocket','Stash','Quantumult X','Egern']){
  const file=variant==='min'?'hghub.min.js':'hghub.js';
  test(`${app} (${variant}) serves the page, allows public domains and bridges POST requests`,async()=>{
    const script=file==='hghub.js'?source:await readFile(new URL('../dist/'+file,import.meta.url),'utf8');
    const qx=app==='Quantumult X',store=new Map(),calls=[];
    const mediaText='#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://www.ppnix.com/info/m3u8/key"\n'+('#EXTINF:6,\nhttps://cdn.example.com/'+ 's'.repeat(90)+'.ts\n').repeat(3000)+'#EXT-X-ENDLIST';
    const mediaResponse=url=>({status:200,headers:{'Content-Type':url.endsWith('/key')?'application/octet-stream':'application/vnd.apple.mpegurl'},body:url.endsWith('/key')?Uint8Array.from({length:32},(_,i)=>i):url.endsWith('.ts')?Uint8Array.of(0,255,128):mediaText});
    const plainHeaders={Location:'/next','Set-Cookie':'sid=guest; Expires=Wed, 09 Jun 2038 10:18:14 GMT, second=two; Path=/','X-Upstream':'yes'};
    const read=key=>store.get(key)??null,write=(value,key)=>{store.set(key,value);return true;};
    const run=async(path,body,origin=config.host,protocol='https')=>{
      const req={url:`${protocol}://${origin}${path}`,method:body===undefined?'GET':'POST',
        headers:{Origin:`https://${origin}`,'X-HG-Token':config.token},body:JSON.stringify(body)};
      return new Promise(resolve=>{
        const ctx={$request:req,setTimeout,clearTimeout,$done:out=>resolve(qx?out:out.response||out)};
        if(qx){
          ctx.$prefs={valueForKey:read,setValueForKey:write};
          ctx.$task={fetch:async options=>{if(options.method==='GET'){const r=mediaResponse(options.url);return {statusCode:r.status,headers:r.headers,body:typeof r.body==='string'?r.body:undefined,bodyBytes:typeof r.body!=='string'?r.body.buffer:undefined};}calls.push(options);return {statusCode:302,headers:plainHeaders,body:'ok',bodyBytes:Uint8Array.of(0,255,128).buffer};}};
        }else{
          ctx.$persistentStore={read,write};
          ctx.$httpClient={get:(options,done)=>{const r=mediaResponse(options.url);done(null,{status:r.status,headers:r.headers},r.body);},post:(options,done)=>{calls.push(options);done(null,{status:302,headers:plainHeaders},options['binary-mode']?Uint8Array.of(9,0,255,128,9).subarray(1,4):'ok');}};
        }
        if(app==='Loon')ctx.$loon={};
        if(app==='Shadowrocket')ctx.$rocket={};
        if(app==='Egern')ctx.Egern={};
        if(app==='Stash')ctx.$environment={'stash-version':'1'};
        vm.runInNewContext(script,ctx);
      });
    };
    const status=res=>qx?Number(res.status.split(' ')[1]):res.status;
    assert.equal(status(await run('/')),200);
    const icon=await run('/icon.png');
    assert.equal(status(icon),200);
    assert.equal(icon.headers['Content-Type'],'image/png');
    assert.deepEqual(Buffer.from(qx?icon.bodyBytes:icon.body),await readFile(new URL('../src/icon.png',import.meta.url)));
    assert.equal(status(await run('/',undefined,'other.example.com')),404);
    assert.equal(status(await run('/',undefined,config.host,'http')),404);
    assert.deepEqual(JSON.parse((await run('/api/status')).body),{app,version:'0.8.10',build:config.build});
    const playbackId='a'.repeat(32),key=Array.from({length:16},(_,i)=>i);
    assert.equal(status(await run('/api/playback',{action:'create',id:playbackId,pluginId:'local.ppnix',stream:{url:'https://www.ppnix.com/list.m3u8',format:'hls',headers:{Referer:'https://source.example.com/'}}})),200);
    const manifest=(await run('/media/'+playbackId+'/root')).body;
    assert.ok(manifest.length>262144);assert.ok(store.get('hghub.playback').length<2048);
    const keyPath=/URI="([^"]+)"/.exec(manifest)[1];
    const keyResponse=await run(keyPath);
    assert.deepEqual(Array.from(new Uint8Array(qx?keyResponse.bodyBytes:keyResponse.body)),key);
    const segment=manifest.split('\n').find(l=>l.startsWith('/media/'));
    const forwarded=await run(segment);
    if(qx){assert.equal(status(forwarded),200);assert.deepEqual(Array.from(new Uint8Array(forwarded.bodyBytes)),[0,255,128]);}
    else{assert.match(forwarded.url,/^https:\/\/cdn.example.com/);assert.equal(forwarded.headers.referer,'https://source.example.com/');assert.equal(forwarded.headers.Host,'cdn.example.com');assert.equal(forwarded.headers['x-hg-token'],undefined);}
    assert.equal(status(await run('/api/playback',{action:'release',id:playbackId})),200);
    assert.equal(status(await run('/media/'+playbackId+'/root')),404);
    const saved={url:'https://api.example.com/manifest.json',name:'已刷新',lastChecked:100};
    const second={url:'https://other.example.com/manifest.json',name:'另一个订阅',lastChecked:25};
    const list=async()=>JSON.parse((await run('/api/subscriptions')).body).subscriptions;
    assert.deepEqual(await list(),[]);
    assert.equal(status(await run('/api/subscriptions',{action:'save',subscription:saved})),200);
    assert.equal(status(await run('/api/subscriptions',{action:'save',subscription:second})),200);
    assert.deepEqual(JSON.parse(store.get('hghub.sub')),[saved,second]);
    assert.deepEqual(await list(),[saved,second]);
    assert.equal(status(await run('/api/subscriptions',{action:'save',subscription:{...saved,url:'https://name:pass@api.example.com/manifest.json'}})),400);
    assert.equal(status(await run('/api/subscriptions',{action:'remove',url:second.url})),200);
    assert.deepEqual(await list(),[saved]);
    assert.equal(status(await run('/api/fetch',{url:'https://127.0.0.1/'})),400);
    const request={url:'https://api.example.com/post',method:'POST',body:'payload',timeoutMs:3500};
    const reply=await run('/api/fetch',request);
    assert.equal(status(reply),200);
    const {headers,...result}=JSON.parse(reply.body);
    assert.deepEqual(result,{status:302,data:'ok',url:request.url,fromCache:false,setCookies:['sid=guest; Expires=Wed, 09 Jun 2038 10:18:14 GMT','second=two; Path=/']});
    assert.equal(headers.location,'/next');
    assert.equal(headers['x-upstream'],'yes');
    assert.equal(headers['set-cookie'],undefined);
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,request.url);
    assert.equal(calls[0].body,request.body);
    const binary=JSON.parse((await run('/api/fetch',{...request,binary:true,credentials:'omit'})).body);assert.equal(binary.encoding,'base64');assert.equal(binary.data,'AP+A');assert.deepEqual(binary.setCookies,[]);
    if(!qx)assert.equal(calls[1]['binary-mode'],true);
    if(qx) {
      assert.equal(calls[0].method,'POST');
      assert.equal(calls[0].opts.redirection,false);
      assert.equal(calls[0].opts['auto-cookie'],false);
    }else{
      assert.equal(calls[0].timeout,app==='Loon'?3500:3.5);
      assert.equal(calls[0]['auto-cookie'],false);
      assert.equal(calls[0]['auto-redirect'],false);
    }
  });
}

test('subscription storage requires the bridge token and same origin',async()=>{
  for (const headers of [{'X-HG-Token':'bad'},{Origin:'https://other.example.com'}]) {
    assert.equal((await request('/api/subscriptions',{headers})).response.status,403);
    assert.equal((await request('/api/subscriptions',{headers,body:{action:'remove',url:'https://api.example.com/manifest.json'}})).response.status,403);
  }
});
