// Local acceptance harness; production runs the same script inside Surge/Loon.
import http from 'node:http';
import {Readable} from 'node:stream';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const root=new URL('../dist/',import.meta.url),store=new Map(),port=Number(process.env.PORT||8787);
const script=await readFile(new URL('pps.min.js',root),'utf8');
const mediaScript=await readFile(new URL('pps-media.min.js',root),'utf8');
const {host}=JSON.parse(await readFile(new URL('build-info.json',root),'utf8'));
const server=http.createServer(async(req,res)=>{
  if(req.url.startsWith('/download/')){
    const name=req.url.slice('/download/'.length);
    if(!['pps.js','pps.min.js','pps-media.js','pps-media.min.js','PPS.sgmodule','PPS.plugin','demo.js','demo.min.js'].includes(name)){res.writeHead(404);return res.end();}
    let body=await readFile(new URL(name,root),'utf8');
    if(!name.endsWith('.js'))body=body.replace(/script-path=[^\s,]+/,()=>`script-path=http://${req.headers.host}/download/pps.min.js`);
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(body);
  }
  const chunks=[];for await(const c of req)chunks.push(c);
  const client=Object.fromEntries(['get','head','post','put','patch','delete'].map(method=>[method,async(options,callback)=>{
    try{const r=await fetch(options.url,{method:method.toUpperCase(),headers:options.headers,body:options.body,redirect:'manual',signal:AbortSignal.timeout(options.timeout*1000)});callback(null,{status:r.status,headers:{...Object.fromEntries(r.headers),'set-cookie':r.headers.getSetCookie()}},options['binary-mode']?new Uint8Array(await r.arrayBuffer()):await r.text());}catch(e){callback(e.message);}
  }]));
  vm.runInNewContext(req.url.startsWith('/media/')?mediaScript:script,{$request:{url:'https://'+host+req.url,method:req.method,headers:{...req.headers,...(req.headers.origin?{origin:'https://'+host}:{})},body:Buffer.concat(chunks).toString()},$persistentStore:{read:k=>store.get(k)||null,write:(v,k)=>{store.set(k,v);return true;}},$httpClient:client,setTimeout,clearTimeout,console,$done:async out=>{
    if(out.response){res.writeHead(out.response.status,out.response.headers);return res.end(out.response.body);}
    const controller=new AbortController();res.on('close',()=>controller.abort());
    try{const r=await fetch(out.url,{method:req.method,headers:out.headers,signal:controller.signal});const headers=Object.fromEntries(r.headers);delete headers['content-encoding'];delete headers['transfer-encoding'];res.writeHead(r.status,headers);if(!r.body)return res.end();Readable.fromWeb(r.body).on('error',e=>{if(!res.destroyed)res.destroy(e);}).pipe(res);}
    catch(e){if(!res.headersSent)res.writeHead(502);res.end(e.name==='AbortError'?'':e.message);}
  }}, {timeout:3000});
});
server.listen(port,'0.0.0.0',()=>console.log(`Preview http://localhost:${port}\nLAN installation http://<PC-LAN-IP>:${port}/download/PPS.sgmodule or PPS.plugin\nServer is only needed for preview and initial script download.`));
