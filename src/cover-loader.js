import {imageRequest,fetchImage} from './image-resources.js';

// Covers are the most repeated proxy traffic in the app: every bridged cover is a
// proxy fetch plus a base64 round trip. Keep decoded covers in a small LRU so
// switching tabs or coming back from a detail page does not fetch them again,
// and run a few bridged loads in parallel instead of two at a time.
const MAX_CACHED=60,MAX_CACHED_BYTES=12*1024*1024,CONCURRENCY=4;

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
        img.onload=()=>{if(current()){node.replaceChildren(img);node.classList.add('cover-ready');delete node.dataset.coverError;}};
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
              flight=fetchImage(request,fetchResource).then(result=>{
                const url=URL.createObjectURL(new Blob([result.bytes],{type:result.type}));
                remember(key,url,result.bytes.length);
                return url;
              }).finally(()=>pending.delete(key));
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
