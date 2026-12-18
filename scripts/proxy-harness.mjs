// Exercise the distributed minified Surge entry. Node supplies the native transport.
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
export async function proxyHarness(){
  const script=await readFile(new URL('../dist/pps.min.js',import.meta.url),'utf8');
  const source=await readFile(new URL('../dist/pps.js',import.meta.url),'utf8');
  const config=JSON.parse(source.match(/const HG_CONFIG=(.+);/)[1]),store=new Map();
  const send=async(options,done)=>{try{
    const r=await fetch(options.url,{method:options.method||'GET',headers:options.headers,body:options.body,redirect:'manual',signal:AbortSignal.timeout(options.timeout*1000)});
    done(null,{status:r.status,headers:{...Object.fromEntries(r.headers),'set-cookie':r.headers.getSetCookie()}},options['binary-mode']?new Uint8Array(await r.arrayBuffer()):await r.text());
  }catch(e){done(e.message);}};
  const request=(path,{body,method,headers={}}={})=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Proxy request timeout')),25000);
    vm.runInNewContext(script,{$request:{url:'https://'+config.host+path,method:method||(body===undefined?'GET':'POST'),headers:{'X-HG-Token':config.token,...headers},body:body===undefined?undefined:JSON.stringify(body)},
      $persistentStore:{read:k=>store.get(k)||null,write:(v,k)=>{store.set(k,v);return true;}},
      $httpClient:Object.fromEntries(['get','head','post','put','patch','delete'].map(method=>[method,(options,done)=>send({...options,method:method.toUpperCase()},done)])),
      setTimeout,clearTimeout,console,$done:out=>{clearTimeout(timer);resolve(out.response||{forward:out});}},{timeout:3000});
  });
  const api=async(path,body)=>{const r=await request('/api/'+path,{body});const data=JSON.parse(r.body);if(r.status!==200||data.error)throw Error(data.error||'HTTP '+r.status);return data;};
  return {request,api,store,config};
}
