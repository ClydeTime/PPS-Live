// Minimal danmaku (bullet comment) renderer: items are {text,time}
// seconds, flown right-to-left across lanes over the video.
export function parseDanmaku(text){
  let data;
  try{data=JSON.parse(text);}catch{return [];}
  if(!Array.isArray(data))return [];
  return data
    .filter(d=>d&&typeof d.text==='string'&&d.text.trim()&&Number.isFinite(Number(d.time)))
    .map(d=>({text:d.text.replace(/&#92;/g,'\\').replace(/&#039;/g,"'").slice(0,100),time:Math.max(0,Number(d.time))}))
    .sort((a,b)=>a.time-b.time);
}
export function createDanmaku(layer,video){
  const lanes=8,laneFreeAt=new Array(lanes).fill(0);
  let items=[],index=0,lastTime=0,timer=null,enabled=true;
  const clear=()=>{layer.replaceChildren();laneFreeAt.fill(0);};
  const emit=item=>{
    const width=layer.clientWidth||video.clientWidth||360;
    const el=document.createElement('span');
    el.className='danmaku-item';el.textContent=item.text;
    layer.append(el);
    const w=el.offsetWidth||item.text.length*16;
    const duration=Math.max(5,(width+w)/110); // ~110 px/s
    const now=performance.now();
    let lane=laneFreeAt.findIndex(t=>t<=now);
    if(lane<0)lane=laneFreeAt.indexOf(Math.min(...laneFreeAt));
    laneFreeAt[lane]=now+(w+40)/110*1000;
    el.style.top=(lane*(100/lanes))+'%';
    const anim=el.animate(
      [{transform:`translateX(${width}px)`},{transform:`translateX(${-w-8}px)`}],
      {duration:duration*1000,easing:'linear',fill:'forwards'});
    anim.onfinish=()=>el.remove();
    if(video.paused)anim.pause();
  };
  const tick=()=>{
    if(!enabled)return;
    const now=video.currentTime||0;
    if(now<lastTime-1||now>lastTime+3){clear();index=items.findIndex(d=>d.time>now);if(index<0)index=items.length;}
    lastTime=now;
    while(index<items.length&&items[index].time<=now){
      if(now-items[index].time<2)emit(items[index]);
      index++;
    }
  };
  return {
    load(list){items=list;index=0;lastTime=video.currentTime||0;clear();
      index=items.findIndex(d=>d.time>lastTime);if(index<0)index=items.length;},
    start(){if(timer)return;timer=setInterval(tick,250);tick();},
    stop(){clearInterval(timer);timer=null;clear();items=[];},
    setEnabled(value){enabled=value;layer.hidden=!value;if(!value)clear();
      else{lastTime=video.currentTime||0;index=items.findIndex(d=>d.time>lastTime);if(index<0)index=items.length;}},
    syncPause(){for(const el of layer.children)for(const a of el.getAnimations())video.paused?a.pause():a.play();},
    // Layer width changed (pseudo-fullscreen toggle): in-flight items
    // animate over the old width, so drop them and re-emit the last
    // two seconds at the new width.
    refresh(){if(!enabled||!items.length)return;clear();
      const now=video.currentTime||0;lastTime=now;
      index=items.findIndex(d=>d.time>now-2);if(index<0)index=items.length;
      tick();},
  };
}
