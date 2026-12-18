import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePlayback,streamIssue,matchingResolvers,resolverHeaders,externalURL} from '../src/playback.js';
import {boundedRange,createMediaBridge,rewritePlaylist} from '../src/media-bridge.js';
const checkURL=u=>{if(!/^https:\/\/[a-z.-]+\//.test(u))throw Error('bad URL');return u;};
const reply=(status,body,type)=>({status,body,headers:{'Content-Type':type}});
function host(send,options={}){const values=new Map();return createMediaBridge({store:{read:k=>values.get(k),write:(v,k)=>{values.set(k,v);return true;}},send,reply,checkURL,byteView:b=>new Uint8Array(b),nativeForward:true,...options});}
const id='c'.repeat(32),stream={url:'https://source.example/list.m3u8',format:'hls'};
test('small registration replaces full-manifest POST; special headers are supported',async()=>{
 let payload;const result=await preparePlayback({...stream,headers:{referer:'https://override.example/'}},{meta:{id:'fixture',defaultHeaders:{Referer:'https://source.example/'}}},async p=>{payload=p;return {id:p.id,url:'/media/'+p.id+'/root'};});
 assert.match(result.id,/^[a-f0-9]{32}$/);assert.equal(payload.action,'create');assert.equal(payload.stream.headers.referer,'https://override.example/');assert.ok(JSON.stringify(payload).length<1024);assert.equal(streamIssue(payload.stream),'');
});
test('HLS rewrites nested playlists, audio, key, map, part and query relative to final URL',()=>{
 const text='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="audio/list.m3u8?x=1"\n#EXT-X-KEY:METHOD=AES-128,URI="../key"\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-PART:DURATION=1,URI="part.m4s"\n#EXT-X-STREAM-INF:BANDWIDTH=123\n../child.m3u8?token=abc\n';
 const out=rewritePlaylist(text,'https://cdn.example/a/master.m3u8',id,checkURL);
 assert.match(out,/\/playlist\?url=https%3A%2F%2Fcdn.example%2Fa%2Faudio/);
 assert.match(out,/\/key\?url=https%3A%2F%2Fcdn.example%2Fkey/);
 assert.match(out,/\/segment\?url=https%3A%2F%2Fcdn.example%2Fa%2Finit.mp4/);
 assert.match(out,/child.m3u8%3Ftoken%3Dabc/);
 assert.throws(()=>rewritePlaylist('<html>blocked</html>','https://source.example/',id,checkURL),/不是 HLS/);
});
test('redirects strip credentials permanently; child credentials do not leak to CDN',async()=>{
 const calls=[];const bridge=host(async r=>{calls.push(r);if(calls.length===1)return{status:302,headers:{Location:'https://cdn.example/new/list.m3u8'}};if(r.url.endsWith('.ts'))return{status:206,headers:{'Content-Range':'bytes 100-300/1000'},body:new Uint8Array(201)};return{status:200,headers:{},body:'#EXTM3U\n#EXTINF:1,\npart.ts\n'};});
 bridge.manage({action:'create',id,stream:{...stream,headers:{Cookie:'session',Authorization:'secret',Referer:'https://source.example/'}}});
 const response=await bridge.serve({url:'https://pps.com/media/'+id+'/root',method:'GET',headers:{}});
 assert.equal(response.status,200);assert.equal(calls[1].headers.cookie,undefined);assert.equal(calls[1].headers.authorization,undefined);
 const path=response.body.split('\n').find(s=>s.startsWith('/media/'));
 const media=await bridge.serve({url:'https://pps.com'+path,method:'GET',headers:{Range:'bytes=100-300','If-Range':'etag','X-HG-Token':'secret',Cookie:'browser','User-Agent':'Browser fixture'}});
 assert.equal(media.status,206);assert.equal(media.headers['content-range'],'bytes 100-300/1000');const sent=calls.at(-1).headers;
 assert.equal(sent.range,'bytes=100-300');assert.equal(sent['if-range'],'etag');assert.equal(sent.cookie,undefined);assert.equal(sent['x-hg-token'],undefined);assert.equal(sent.referer,'https://source.example/');
 assert.equal(sent['user-agent'],'Browser fixture');
});
test('source failures are visible as per-session diagnostics and sessions can be released',async()=>{
 const bridge=host(async()=>({status:403,headers:{},body:'Forbidden'}));bridge.manage({action:'create',id,stream});
 assert.equal((await bridge.serve({url:'https://pps.com/media/'+id+'/root',method:'GET',headers:{}})).status,502);
 assert.match(bridge.manage({action:'status',id}).body.errorDetail.message,/403/);
 bridge.manage({action:'release',id});assert.equal((await bridge.serve({url:'https://pps.com/media/'+id+'/root',method:'GET',headers:{}})).status,404);
});
test('page resolver matching and credential separation; external schemes reject script injection',()=>{
 const entries=[{meta:{id:'a',kind:'resolver',matches:['*.example.com']},status:'ready'},{meta:{id:'b',kind:'resolver',matches:['*']},status:'ready'}];
 assert.deepEqual(matchingResolvers({url:'https://video.example.com/a'},entries).map(e=>e.meta.id),['a','b']);
 assert.deepEqual(matchingResolvers({url:'https://example.com/a'},entries).map(e=>e.meta.id),['b']);
 assert.deepEqual(matchingResolvers({url:'https://example.com/a',resolverId:'missing'},entries),[]);
 assert.deepEqual(resolverHeaders({Cookie:'private',Referer:'https://source.example/'},{authorization:'private'}),{referer:'https://source.example/'});
 assert.equal(streamIssue({kind:'page',url:'https://example.com/'}),'');assert.throws(()=>externalURL('javascript:alert(1)'),/协议/);
});
test('echo-only transport bounds progressive ranges and preserves 206, 416 and HEAD',async()=>{
 const calls=[];let status=206;
 const bridge=host(async req=>{calls.push(req);return {status,headers:{'Content-Range':status===416?'bytes */10000':'bytes 0-1/10000','Content-Length':'10000','Accept-Ranges':'bytes'},body:new Uint8Array([1,2])};},{nativeForward:false});
 bridge.manage({action:'create',id,stream:{url:'https://source.example/video.mp4',format:'progressive',headers:{Referer:'https://source.example/'}}});
 const url='https://pps.com/media/'+id+'/root';
 const r=await bridge.serve({url,method:'GET',headers:{range:'bytes=0-1'}});assert.equal(r.status,206);assert.equal(r.headers['content-range'],'bytes 0-1/10000');assert.equal(calls[0].headers.range,'bytes=0-1');assert.equal(calls[0].headers.referer,'https://source.example/');
 status=416;assert.equal((await bridge.serve({url,method:'GET',headers:{range:'bytes=20000-'}})).status,416);
 status=200;const head=await bridge.serve({url,method:'HEAD',headers:{}});assert.equal(head.body,'');assert.equal(head.headers['content-length'],'10000');assert.equal(calls.at(-1).method,'head');
 assert.equal((await bridge.serve({url,method:'GET',headers:{}})).status,502);
 assert.equal(boundedRange('bytes=500-'),'bytes=500-2097651');assert.equal(boundedRange('bytes=-9999999'),'bytes=-2097152');assert.throws(()=>boundedRange('bytes=0-1,4-5'),/Range/);
});
test('HTTP subresources use the HTTPS local bridge and never carry credentials',async()=>{
 const bridge=host(async()=>({status:200,headers:{},body:'#EXTM3U\nhttp://cdn.example/part.ts\n'}),{checkURL:u=>{assert.match(u,/^https?:\/\//);return u;}});
 bridge.manage({action:'create',id,stream:{...stream,headers:{Cookie:'secret',Authorization:'secret'}}});
 const manifest=await bridge.serve({url:'https://pps.com/media/'+id+'/root',method:'GET',headers:{}});
 const path=manifest.body.split('\n')[1],part=await bridge.serve({url:'https://pps.com'+path,method:'GET',headers:{}});
 assert.equal(part.forward.url,'http://cdn.example/part.ts');assert.equal(part.forward.headers.cookie,undefined);assert.equal(part.forward.headers.authorization,undefined);
});
test('mislabeled HTML is exposed as a page; probe redirects do not leak credentials',async()=>{
 const calls=[];const bridge=host(async req=>{calls.push(req);return calls.length===1?{status:302,headers:{location:'https://cdn.example/watch'}}:{status:200,headers:{'Content-Type':'text/html; charset=utf-8'}};});
 const response=await bridge.probe({stream:{url:stream.url,headers:{Cookie:'private'}}});
 assert.equal(response.body.kind,'page');assert.equal(response.body.url,'https://cdn.example/watch');assert.equal(calls[0].method,'head');assert.equal(calls[1].headers.cookie,undefined);
 const registered=[];const prepared=await preparePlayback({url:'https://source.example/watch',format:'progressive'},{meta:{id:'fixture'}},async p=>{registered.push(p);return response.body;});
 assert.equal(prepared.kind,'page');assert.deepEqual(registered.map(p=>p.action),['probe']);
 const unsupported=host(async()=>({status:405,headers:{}}));assert.equal((await unsupported.probe({stream})).body.kind,'media');
});
test('32-byte AES key bodies are normalized regardless of plugin or key URL',async()=>{
 const keyPath='/media/'+id+'/key?url='+encodeURIComponent('https://mirror.example/info/m3u8/key');
 const raw=host(async()=>({status:200,headers:{},body:Uint8Array.from({length:32},(_,i)=>i+40)}));
 raw.manage({action:'create',id,pluginId:'some.other-id',stream});
 assert.deepEqual(Array.from((await raw.serve({url:keyPath,method:'GET',headers:{}})).body),Array.from({length:16},(_,i)=>i+40));
 const hex=host(async()=>({status:200,headers:{},body:new TextEncoder().encode('00112233445566778899aabbccddeeff')}));
 hex.manage({action:'create',id,stream});
 assert.deepEqual(Array.from((await hex.serve({url:keyPath,method:'GET',headers:{}})).body),Array.from(new TextEncoder().encode('0011223344556677')));
 const bad=host(async()=>({status:200,headers:{},body:Uint8Array.of(1,2,3)}));
 bad.manage({action:'create',id,stream});
 assert.equal((await bad.serve({url:keyPath,method:'GET',headers:{}})).status,502);
});
test('echo-host HLS segment fetch retries through flaky gateways',async()=>{
 let tries=0;const bridge=host(async r=>{
   if(r.url.endsWith('.ts')){tries++;if(tries<3)throw Error('Client-side stream closed');return {status:200,headers:{'Content-Type':'application/octet-stream'},body:Uint8Array.of(0x47,9)};}
   return {status:200,headers:{},body:'#EXTM3U\nhttps://cdn.example/part.ts\n'};
 },{nativeForward:false});
 bridge.manage({action:'create',id,stream});
 const manifest=await bridge.serve({url:'https://pps.com/media/'+id+'/root',method:'GET',headers:{}});
 const path=manifest.body.split('\n')[1],part=await bridge.serve({url:'https://pps.com'+path,method:'GET',headers:{}});
 assert.equal(tries,3);assert.equal(part.status,200);assert.equal(part.headers['Content-Type'],'video/mp2t');
 assert.deepEqual(Array.from(part.body),[0x47,9]);
});
test('ranged segment slices a full-body upstream response',async()=>{
 const bridge=host(async r=>r.url.endsWith('.ts')
   ?{status:200,headers:{},body:Uint8Array.from({length:1000},(_,i)=>i%256)}
   :{status:200,headers:{},body:'#EXTM3U\nhttps://cdn.example/part.ts\n'});
 bridge.manage({action:'create',id,stream});
 const manifest=await bridge.serve({url:'https://pps.com/media/'+id+'/root',method:'GET',headers:{}});
 const path=manifest.body.split('\n')[1];
 const part=await bridge.serve({url:'https://pps.com'+path,method:'GET',headers:{Range:'bytes=100-299'}});
 assert.equal(part.status,206);assert.equal(part.headers['content-range'],'bytes 100-299/1000');
 assert.equal(part.body.length,200);assert.equal(part.body[0],100);
});
