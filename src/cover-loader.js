import {imageRequest,fetchImage} from './image-resources.js';

// Covers are the most repeated proxy traffic in the app: every bridged cover is a
// proxy fetch plus a base64 round trip. Keep decoded covers in a small LRU so
// switching tabs or coming back from a detail page does not fetch them again,
// and run a few bridged loads in parallel instead of two at a time.
const MAX_CACHED=60,MAX_CACHED_BYTES=12*1024*1024,CONCURRENCY=4;

// Bridged covers also persist in Cache Storage so reopening the page does
// not re-download and re-decrypt every cover through the proxy. Entries
// are keyed by a hash of the request; adult-control-off clears the store.
const PERSIST_CACHE='pps-covers-v1';
const persistKey=key=>{let h1=0x811c9dc5,h2=0x01000193;for(let i=0;i<key.length;i++){h1=Math.imul(h1^key.charCodeAt(i),0x01000193);h2=Math.imul(h2+key.charCodeAt(i),0x85ebca6b);}return 'https://pps.com/__cover__/'+(h1>>>0).toString(16)+'-'+(h2>>>0).toString(16);};
async function persistRead(key){
  try{
    if(typeof caches==='undefined')return null;
    const cache=await caches.open(PERSIST_CACHE),hit=await cache.match(persistKey(key));
    if(!hit)return null;
    const blob=await hit.blob();
    return {url:URL.createObjectURL(blob),bytes:blob.size};
  }catch{return null;}
}
async function persistWrite(key,bytes,type){
  try{
    if(typeof caches==='undefined')return;
    const cache=await caches.open(PERSIST_CACHE);
    await cache.put(persistKey(key),new Response(new Blob([bytes],{type}),{headers:{'Content-Type':type}}));
    const keys=await cache.keys();
    for(const stale of keys.slice(0,Math.max(0,keys.length-240)))await cache.delete(stale);
  }catch{}
}
export function createCoverLoader(fetchResource){
  let epoch=0,running=0,queue=[];
  const cache=new Map(),pending=new Map(),states=new WeakMap();
  let cachedBytes=0;
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);states.get(entry.target)?.start();}
  },{rootMargin:'320px'});
  function pump(){
    while(running<CONCURRENCY&&queue.length){
      const task=queue.shift();
      if(task.state.epoch!==epoch)continue;
      running++;
      task.run().catch(()=>{}).finally(()=>{running--;pump();});
    }
  }
  function remember(key,url,bytes){
    const old=cache.get(key);
    if(old){cachedBytes-=old.bytes;URL.revokeObjectURL(old.url);cache.delete(key);}
    cache.set(key,{url,bytes});cachedBytes+=bytes;
    while(cache.size>MAX_CACHED||cachedBytes>MAX_CACHED_BYTES){
      const [oldestKey,oldest]=cache.entries().next().value;
      if(oldestKey===key)break;
      cache.delete(oldestKey);cachedBytes-=oldest.bytes;URL.revokeObjectURL(oldest.url);
    }
  }
  return {
    // Cancel queued work for the view being left; decoded covers stay cached.
    reset(){epoch++;queue=[];observer.disconnect();},
    clearPersisted(){try{if(typeof caches!=='undefined')caches.delete(PERSIST_CACHE);}catch{}},
    // Re-arm covers in a kept-alive subtree (search results) after a reset.
    revive(root){
      root.querySelectorAll('.cover').forEach(node=>{
        const state=states.get(node);
        if(state&&!node.querySelector('img')){state.epoch=epoch;observer.observe(node);}
      });
    },
    create(item,defaults={}){
      const node=document.createElement('div');node.className='cover';node.setAttribute('aria-hidden','true');
      const fallback=document.createElement('span');fallback.className='tile';fallback.textContent=item.title?.slice(0,1)||'HG';node.append(fallback);
      if(!item.cover)return node;
      let request;
      try{request=imageRequest(item.cover,defaults);}catch(e){node.dataset.coverError=e.message;return node;}
      const key=request.url+'\n'+JSON.stringify(request.headers)+'\n'+(request.transform?request.transform.type+request.transform.iv:'');
      const state={epoch};
      states.set(node,state);
      const current=()=>state.epoch===epoch&&node.isConnected;
      const failed=e=>{if(current()){node.title='封面加载失败：'+e.message;node.dataset.coverError=e.message;}};
      const display=(url,onError)=>{
        const img=new Image();img.alt='';img.referrerPolicy='no-referrer';img.decoding='async';
        img.onload=()=>{if(current()){
          if(img.naturalWidth&&img.naturalWidth<img.naturalHeight){
            // Portrait poster in a landscape frame: fill the side bars
            // with a blurred, darkened copy of the poster itself instead
            // of flat empty panels.
            node.classList.add('portrait');
            const bg=new Image();bg.alt='';bg.className='cover-bg';bg.src=img.src;
            node.replaceChildren(bg,img);
          }else node.replaceChildren(img);
          node.classList.add('cover-ready');delete node.dataset.coverError;}};
        img.onerror=onError;img.src=url;
      };
      const bridge=()=>{
        const hit=cache.get(key);
        if(hit){cache.delete(key);cache.set(key,hit);display(hit.url,()=>failed(Error('图片解码失败')));return;}
        queue.push({state,run:async()=>{
          if(!current())return;
          try{
            let flight=pending.get(key);
            if(!flight){
              flight=(async()=>{
                const persisted=await persistRead(key);
                if(persisted){remember(key,persisted.url,persisted.bytes);return persisted.url;}
                const result=await fetchImage(request,fetchResource);
                const url=URL.createObjectURL(new Blob([result.bytes],{type:result.type}));
                remember(key,url,result.bytes.length);
                persistWrite(key,result.bytes,result.type);
                return url;
              })().finally(()=>pending.delete(key));
              pending.set(key,flight);
            }
            const url=await flight;
            if(current())display(url,()=>failed(Error('图片解码失败')));
          }catch(e){failed(e);}
        }});
        pump();
      };
      state.start=()=>request.direct?display(request.url,bridge):bridge();
      observer.observe(node);
      return node;
    }
  };
}
