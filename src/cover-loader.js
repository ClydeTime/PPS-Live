import {imageRequest,fetchImage} from './image-resources.js';

export function createCoverLoader(fetchResource){
  let epoch=0,running=0,queue=[];
  const objectURLs=new Set(),loads=new WeakMap();
  const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);loads.get(entry.target)?.();}},{rootMargin:'240px'});
  function pump(){
    while(running<2&&queue.length){const task=queue.shift();if(task.epoch!==epoch)continue;running++;
      task.run().catch(()=>{}).finally(()=>{running--;pump();});
    }
  }
  return {
    reset(){epoch++;queue=[];observer.disconnect();for(const url of objectURLs)URL.revokeObjectURL(url);objectURLs.clear();},
    create(item,defaults={}){
      const node=document.createElement('div');node.className='cover';node.setAttribute('aria-hidden','true');
      const fallback=document.createElement('span');fallback.className='tile';fallback.textContent=item.title?.slice(0,1)||'HG';node.append(fallback);
      if(!item.cover)return node;
      const turn=epoch;let request;
      try{request=imageRequest(item.cover,defaults);}catch(e){node.dataset.coverError=e.message;return node;}
      const current=()=>turn===epoch&&node.isConnected;
      const failed=e=>{if(current()){node.title='封面加载失败：'+e.message;node.dataset.coverError=e.message;}};
      const display=(url,onError)=>{const img=new Image();img.alt='';img.referrerPolicy='no-referrer';img.decoding='async';img.onload=()=>{if(current()){node.replaceChildren(img);delete node.dataset.coverError;}};img.onerror=onError;img.src=url;};
      const bridge=()=>{queue.push({epoch:turn,run:async()=>{
        if(!current())return;
        try{const result=await fetchImage(request,fetchResource);if(!current())return;
          const url=URL.createObjectURL(new Blob([result.bytes],{type:result.type}));objectURLs.add(url);
          display(url,()=>failed(Error('图片解码失败')));
        }catch(e){failed(e);}
      }});pump();};
      loads.set(node,()=>request.direct?display(request.url,bridge):bridge());observer.observe(node);
      return node;
    }
  };
}
