// hls.js (389 KB) is not bundled: it would dominate the proxy script
// the proxy software must parse on every wake. It is loaded lazily
// from a pinned CDN copy (SRI-checked) on first HLS playback and
// cached by the browser afterwards; native HLS is the fallback.
let hlsLoad=null;
const loadHls=()=>hlsLoad??=(async()=>{
  for(const src of ['https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.light.min.js',
    'https://unpkg.com/hls.js@1.7.5/dist/hls.light.min.js']){
    try{
      await new Promise((resolve,reject)=>{
        const script=document.createElement('script');
        script.src=src;script.integrity='sha384-/BeMujhYypqhHfF/9NoUd/mu4azOqthJxhAorPzxz/v+J/NBslwnsuXAKDjKNGMv';
        script.crossOrigin='anonymous';script.onload=resolve;script.onerror=reject;
        document.head.append(script);
      });
      if(window.Hls)return window.Hls;
    }catch{}
  }
  return null;
})();
import {createCoverLoader} from './cover-loader.js';
import {relevance} from './search-ranking.js';
import {needsConsent as needs,canBrowse as browse,assertConsent as consent} from './content-access.js';
import {preparePlayback,streamIssue,videoError,matchingResolvers,resolverHeaders,externalURL} from './playback.js';
import {httpsURL,parseManifest,compareVersions,checkIdentity,importBatch} from './subscriptions.js';
import {srtToVtt,isVtt,defaultSubtitleIndex} from './subtitles.js';
import {parseDanmaku,createDanmaku} from './danmaku.js';
const TOKEN=__HG_TOKEN__,BUILD=__HG_BUILD__;
const $=s=>document.querySelector(s),content=$('#content'),message=$('#message');
const read=(key,fallback)=>JSON.parse(localStorage.getItem('hg.'+key)||JSON.stringify(fallback));
const write=(key,value)=>localStorage.setItem('hg.'+key,JSON.stringify(value));
let installed=read('plugins',[]),favorites=read('favorites',[]),active=null,view='home',sequence=0;
let adultEnabled=read('adultEnabled',false)===true;
let watched=read('history',[]);
// Resume position lives in its own key per episode; deleting history
// must clear it too or playback resumes where it left off.
const progressKeyOf=r=>'progress.'+r.pluginId+'.'+r.id+'.'+r.episodeId;
const clearProgress=r=>write(progressKeyOf(r),0);
// Clear-all must sweep every episode's resume key, not just the latest
// episode kept in history, or other episodes still resume mid-way.
// Returns the swept entries so undo can restore them.
const sweepProgress=()=>{
  const saved=[];
  for(let i=0;i<localStorage.length;i++){
    const k=localStorage.key(i);
    if(k?.startsWith('hg.progress.'))saved.push([k,localStorage.getItem(k)]);
  }
  saved.forEach(([k])=>localStorage.removeItem(k));
  return saved;
};
// Empty history means nothing should resume; drop orphan keys left by
// clears that predated progress cleanup.
if(!watched.length)sweepProgress();
const needsConsent=e=>needs(e,adultEnabled),canBrowse=e=>browse(e,adultEnabled),assertConsent=e=>consent(e,adultEnabled);
const workers=new Map();
let stopPlayback=()=>{};
let stopSearch=()=>{};
// Short-lived in-memory caches: returning to a tab or a detail page should not
// re-run the plugin and the proxy bridge for data that is seconds old.
const homeCache=new Map(),detailCache=new Map(),scrollPositions={},homeFilters={};
let savedSearch=null,lastSubscription=null,forceHomeRefresh=false;
function invalidateData(){homeCache.clear();detailCache.clear();savedSearch=null;}
function tell(text,error=false,retry=null){message.textContent=text;message.className=error?'error':'';if(!error)return;if($('#sheet').open){let note=$('#sheet-message');if(!note){note=el('p',undefined,{id:'sheet-message',className:'error',role:'alert'});$('#sheet-body').prepend(note);}note.textContent=text;}else notify(text,retry,'重试');}
function skeletonGrid(count=6){const grid=el('div',undefined,{className:'media-list skeleton-grid'});grid.setAttribute('aria-hidden','true');for(let i=0;i<count;i++){const card=el('div',undefined,{className:'skeleton-card'});card.append(el('span',undefined,{className:'skeleton-cover'}),el('span',undefined,{className:'skeleton-line'}),el('span',undefined,{className:'skeleton-line short'}));grid.append(card);}return grid;}
function el(tag,text,props={}){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;Object.assign(e,props);return e;}
function button(text,fn,primary=false){const b=el('button',text,{className:primary?'primary':''});b.onclick=()=>run(async()=>{b.disabled=true;b.classList.add('loading');b.setAttribute('aria-busy','true');try{await fn();}finally{b.disabled=false;b.classList.remove('loading');b.removeAttribute('aria-busy');}});return b;}
async function run(fn){try{await fn();}catch(e){tell(e.message||String(e),true,()=>run(fn));}}
async function api(path,data){const res=await fetch('/api/'+path,{method:data===undefined?'GET':'POST',headers:{'X-HG-Token':TOKEN,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});const json=await res.json();if(!res.ok||json.error)throw Error(json.error||'桥接失败');return json;}
const covers=createCoverLoader(data=>api('fetch',data));
const videoProbe=document.createElement('video');
const media={codecs:[['h264','video/mp4; codecs="avc1.42E01E"'],['hevc','video/mp4; codecs="hvc1.1.6.L93.B0"']].filter(([,mime])=>videoProbe.canPlayType(mime)).map(([c])=>c),formats:['progressive',...(videoProbe.canPlayType('application/vnd.apple.mpegurl')?['hls']:[])]};
async function load(entry,{inspect=false}={}){
  if(!inspect)assertConsent(entry);
  // Reuse a live worker for the same plugin code: rebuilding re-parses the
  // worker bundle and re-runs endpoint discovery through the proxy.
  const existing=!inspect&&entry.meta?.id&&workers.get(entry.meta.id);
  if(existing&&!existing.dead&&existing.code===entry.code){workers.delete(entry.meta.id);workers.set(entry.meta.id,existing);return existing;}
  const worker=new Worker('/worker.js?v='+BUILD,{type:'module'}),pending=new Map();let id=0,dead=false;
  const handle={entry,code:entry.code,dead:false,methods:[],stop(){dead=true;handle.dead=true;worker.terminate();for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('插件已停止；重新选择来源以加载'));}pending.clear();},call(op,extra={}){
    if(dead)return Promise.reject(Error('插件已停止；重新选择来源以加载'));
    return new Promise((resolve,reject)=>{const callId=++id;const timer=setTimeout(()=>{handle.stop();tell('插件执行超时，已终止；请重新选择来源',true);},20000);pending.set(callId,{resolve,reject,timer});worker.postMessage({id:callId,op,...extra});});
  }};
  worker.onerror=e=>{tell(e.message,true);handle.stop();};
  worker.onmessage=async({data:m})=>{
    if(m.rpc){try{
      let value;if(m.op==='fetch')value=await api('fetch',m.args);
      else if(m.op==='storage'){
        if(!entry.meta?.id)throw Error('工厂初始化期间不支持 storage');
        const key='store.'+entry.meta.id,data=read(key,{}),{op,args}=m.args;
        for(const [k,v] of Object.entries(data))if(v.expiresAt && v.expiresAt<Date.now())delete data[k];
        if(op==='get')value=data[args[0]]?.value;
        if(op==='keys')value=Object.keys(data).filter(k=>k.startsWith(args[0]||''));
        if(op==='set'){if(args[1] instanceof Uint8Array)throw Error('本版 storage 仅支持 JSON 数据');data[args[0]]={value:args[1],expiresAt:args[2]?.ttlSec?Date.now()+args[2].ttlSec*1000:0};if(JSON.stringify(data).length>1048576)throw Error('插件存储超过 1 MiB');write(key,data);}
        if(op==='delete'){delete data[args[0]];write(key,data);}
        if(op==='clear')write(key,{});
      }else throw Error('Unknown worker operation');
      worker.postMessage({rpc:m.rpc,value});
    }catch(e){worker.postMessage({rpc:m.rpc,error:e.message});}return;}
    const p=pending.get(m.id);if(!p)return;clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.value);
  };
  try{const result=await handle.call('init',{code:entry.code,settings:entry.settings||{},media,inspect,endpointId:entry.endpointId});entry.meta=result.meta;handle.methods=result.methods;entry.endpoints=result.endpoints;entry.endpointId=result.endpointId;if(inspect){handle.stop();return handle;}workers.get(entry.meta.id)?.stop();workers.set(entry.meta.id,handle);
    // Keep at most 3 plugin workers alive; evict oldest non-active.
    for(const [wid,w] of workers){if(workers.size<=3)break;if(w!==active&&w!==handle){w.stop();workers.delete(wid);}}
    return handle;}catch(e){handle.stop();throw e;}
}
function invoke(method,params={}){if(!active)throw Error('请先选择内容源');assertConsent(active.entry);return active.call('call',{method,params});}
const sheet=$('#sheet'),sheetBody=$('#sheet-body'),toast=$('#toast');
let toastTimer,undoFavorite,sourceTurn=0;
const bookmark='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M6 4h12v16l-6-4-6 4z"/></svg>';
function notify(text,undo,label='撤销'){clearTimeout(toastTimer);undoFavorite=undo;toast.querySelector('span').textContent=text;const action=toast.querySelector('button');action.hidden=!undo;action.textContent=label;toast.hidden=false;toast.classList.add('show');toastTimer=setTimeout(()=>{toast.hidden=true;toast.classList.remove('show');},undo?6000:3500);}
function hasFavorite(id,pluginId){return favorites.some(f=>f.id===id&&f.pluginId===pluginId);}
function syncFavorites(){document.querySelectorAll('[data-favorite]').forEach(b=>{const saved=hasFavorite(b.dataset.favorite,b.dataset.plugin);b.setAttribute('aria-pressed',String(saved));b.setAttribute('aria-label',(saved?'取消收藏':'收藏')+b.dataset.title);if(b.classList.contains('favorite-text'))b.textContent=saved?'移出收藏':'加入收藏';});}
function favoriteButton(item,pluginId,text=false){const b=button('',()=>toggleFavorite(item,pluginId));b.className=text?'favorite-text primary':'round-button favorite';b.dataset.favorite=item.id;b.dataset.plugin=pluginId;b.dataset.title=item.title||item.id;if(!text)b.innerHTML=bookmark;else b.textContent=hasFavorite(item.id,pluginId)?'移出收藏':'加入收藏';b.setAttribute('aria-pressed',String(hasFavorite(item.id,pluginId)));b.setAttribute('aria-label',(hasFavorite(item.id,pluginId)?'取消收藏':'收藏')+(item.title||item.id));return b;}
function toggleFavorite(item,pluginId){assertConsent(installed.find(p=>p.meta.id===pluginId));const old=favorites.find(f=>f.id===item.id&&f.pluginId===pluginId);if(old)favorites=favorites.filter(f=>f!==old);else favorites.push({id:item.id,title:item.title||item.id,pluginId,cover:item.cover,backdrop:item.backdrop});write('favorites',favorites);syncFavorites();if(view==='settings')renderFavorites();notify(old?'已移出收藏':'已加入收藏',()=>{favorites=favorites.filter(f=>!(f.id===item.id&&f.pluginId===pluginId));if(old)favorites.push(old);write('favorites',favorites);syncFavorites();if(view==='settings')renderFavorites();});}
function showSheet(title,nodes){$('#sheet-title').textContent=title;sheetBody.replaceChildren(...nodes);if(!sheet.open){sheet.showModal();document.body.style.overflow='hidden';}}
function closeSheet(){sheet.close();}
function openSources(){const rows=installed.filter(canBrowse).map(p=>{const b=button('',async()=>{closeSheet();await choose(p.meta.id);notify('已切换到 '+p.meta.name);});b.className='source-line';const copy=el('span');copy.append(el('strong',p.meta.name),el('small',p.meta.version));b.append(copy,el('span',active?.entry.meta.id===p.meta.id?'✓':'○',{className:'check'}));b.setAttribute('aria-pressed',String(active?.entry.meta.id===p.meta.id));return b;});if(!rows.length)rows.push(el('p','还没有可用内容源，先导入订阅或插件。',{className:'muted'}));rows.push(button('添加订阅 / 插件',async()=>{closeSheet();await show('plugins');$('#import-open')?.click();},true));showSheet('切换内容源',rows);}
function sourceOptions(){const select=$('#sources');select.replaceChildren();for(const p of installed.filter(canBrowse))select.append(el('option',p.meta.name,{value:p.meta.id}));if(active)select.value=active.entry.meta.id;$('#source-label').textContent=active?.entry.meta.name||'选择内容源';}
async function choose(id,{navigate=true}={}){const turn=++sourceTurn,generation=++sequence;tell('正在加载来源…');const entry=installed.find(x=>x.meta.id===id);if(!entry)throw Error('来源已移除');const next=await load(entry);if(turn!==sourceTurn)return;active=next;entry.status='ready';delete entry.error;write('plugins',installed);write('active',id);savedSearch=null;sourceOptions();if(navigate&&generation===sequence)await show('home');}
function cover(item,pluginId){return covers.create({...item,cover:item.backdrop||item.cover},installed.find(p=>p.meta.id===pluginId)?.meta.defaultHeaders||{});}
// Swipe left to reveal a delete action (full swipe deletes at once).
function swipeable(node,onDelete,label){
  const wrap=el('div',undefined,{className:'swipe-wrap'});
  const del=button('删除',()=>onDelete());del.className='swipe-delete';
  del.setAttribute('aria-label','删除'+label);del.tabIndex=-1;
  wrap.append(del,node);
  let startX=0,startY=0,dx=0,dragging=false,open=false,moved=false;
  const set=x=>{dx=x;node.style.transform=x?'translateX('+x+'px)':'';};
  node.addEventListener('pointerdown',e=>{
    if(e.pointerType==='mouse'&&e.button!==0)return;
    startX=e.clientX;startY=e.clientY;dragging=true;moved=false;
  });
  node.addEventListener('pointermove',e=>{
    if(!dragging)return;
    const x=e.clientX-startX,y=e.clientY-startY;
    if(!moved&&Math.abs(x)<8)return;
    if(!moved&&Math.abs(y)>Math.abs(x)){dragging=false;return;}
    moved=true;node.setPointerCapture(e.pointerId);
    set(Math.max(-wrap.clientWidth,Math.min(0,(open?-76:0)+x)));
  });
  const end=()=>{
    if(!dragging)return;dragging=false;
    if(!moved)return;
    if(dx<-wrap.clientWidth*0.55){set(-wrap.clientWidth);setTimeout(onDelete,160);return;}
    open=dx<-38;del.tabIndex=open?0:-1;
    node.style.transition='transform .18s';set(open?-76:0);
    setTimeout(()=>node.style.transition='',200);
  };
  node.addEventListener('pointerup',end);
  node.addEventListener('pointercancel',end);
  node.addEventListener('click',e=>{
    if(moved){e.preventDefault();e.stopPropagation();moved=false;return;}
    if(open){e.preventDefault();e.stopPropagation();open=false;del.tabIndex=-1;set(0);}
  },true);
  return wrap;
}
function clearAllButton(label,onClear){
  const b=button('清除全部');b.className='clear-all';
  let armed=false,timer;
  b.onclick=()=>{
    if(!armed){armed=true;b.textContent='确认清除'+label+'？';b.classList.add('armed');
      timer=setTimeout(()=>{armed=false;b.textContent='清除全部';b.classList.remove('armed');},3000);return;}
    clearTimeout(timer);onClear();
  };
  return b;
}
function renderCards(items,parent,{featured=false,pluginId=active?.entry.meta.id,append=false,onSwipeDelete=null}={}){
  const grid=(append&&parent.querySelector(':scope > .media-list'))||el('div',undefined,{className:featured?'featured-list':'media-list'});
  for(const item of items){
    const sourceId=item.pluginId||pluginId;
    if(!canBrowse(installed.find(p=>p.meta.id===sourceId)))continue;
    const card=el('article',undefined,{className:featured?'feature':'media-card'}),open=button('',async()=>{
      const generation=sequence,source=workers.get(sourceId)||await load(installed.find(p=>p.meta.id===sourceId));
      if(generation===sequence)await detail(item.id,source);
    });
    card.dataset.title=item.title||item.id;
    open.className=featured?'feature-open':'card-open';open.setAttribute('aria-label','打开详情：'+(item.title||item.id));
    const image=el('span',undefined,{className:'media-frame'});image.append(cover(item,sourceId));if(item.badge||item.remark)image.append(el('span',item.badge||item.remark,{className:'media-badge'}));
    const copy=el('span',undefined,{className:'card-copy'});copy.append(el('strong',item.title||item.id));
    const meta=[item.year,item.rating?String(item.rating):''].filter(Boolean).join(' · ');
    if(featured&&item.description)copy.append(el('small',item.description));
    else if(meta)copy.append(el('small',meta));
    if(featured){const chip=el('span',undefined,{className:'play-chip'});chip.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>观看';copy.append(chip);}
    open.append(image,copy);card.append(open,favoriteButton(item,sourceId));grid.append(onSwipeDelete?swipeable(card,()=>onSwipeDelete(item),'收藏 '+(item.title||item.id)):card);
  }
  if(!grid.parentNode)parent.append(grid);
}
function listFilter(placeholder,value,onChange){
  const input=el('input',undefined,{type:'text',inputMode:'search',enterKeyHint:'search',autocomplete:'off',placeholder,value,className:'list-filter',ariaLabel:placeholder});
  let timer;
  input.oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>{
    const at=input.selectionStart;onChange(input.value.trim());
    const next=document.querySelector('.list-filter[aria-label="'+placeholder+'"]');
    if(next){next.focus();next.setSelectionRange(at,at);}
  },250);};
  return input;
}
function renderFavorites(limit=20,query=''){
  const section=$('#my-favorites');
  if(!section)return;
  covers.reset();
  const all=favorites.filter(f=>canBrowse(installed.find(p=>p.meta.id===f.pluginId)));
  const visible=query?all.filter(f=>(f.title||'').toLowerCase().includes(query.toLowerCase())):all;
  const head=el('div',undefined,{className:'section-head'});head.append(el('h2','我的收藏'));
  if(visible.length){head.append(el('span',visible.length+' 部',{className:'section-count'}),clearAllButton('收藏',()=>{
    const old=favorites;favorites=[];write('favorites',favorites);syncFavorites();renderFavorites(20,query);
    notify('已清除全部收藏',()=>{favorites=old;write('favorites',favorites);syncFavorites();renderFavorites(20,query);});
  }));}
  section.replaceChildren(head);
  if(all.length>8)section.append(listFilter('筛选收藏',query,q=>renderFavorites(20,q)));
  if(visible.length){renderCards(visible.slice(0,limit),section,{onSwipeDelete:item=>{
    const old=favorites;favorites=favorites.filter(f=>!(f.id===item.id&&f.pluginId===item.pluginId));
    write('favorites',favorites);syncFavorites();renderFavorites(limit,query);
    notify('已删除收藏',()=>{favorites=old;write('favorites',favorites);syncFavorites();renderFavorites(limit,query);});
  }});
    if(visible.length>limit){const more=button('加载更多收藏（'+(visible.length-limit)+' 部）',()=>renderFavorites(limit+20,query));more.className='more-button';section.append(more);}
  }
  else section.append(el('p',query?'没有匹配的收藏':'暂无收藏',{className:'muted empty-box'}));
}
function renderHistory(generation=sequence,limit=20,query=''){
  const section=$('#my-history');if(!section)return;
  const all=watched.filter(r=>canBrowse(installed.find(p=>p.meta.id===r.pluginId)));
  const visible=query?all.filter(r=>(r.title||'').toLowerCase().includes(query.toLowerCase())):all;
  const head=el('div',undefined,{className:'section-head'});head.append(el('h2','观看历史'));
  if(visible.length)head.append(el('span',visible.length+' 部',{className:'section-count'}),clearAllButton('观看历史',()=>{
    const old=watched,saved=sweepProgress();watched=[];write('history',watched);renderHistory(generation,20,query);
    notify('已清除全部观看历史',()=>{watched=old;write('history',watched);saved.forEach(([k,v])=>localStorage.setItem(k,v));renderHistory(generation,20,query);});
  }));
  section.replaceChildren(head);
  if(all.length>8)section.append(listFilter('筛选观看记录',query,q=>renderHistory(generation,20,q)));
  if(!visible.length){section.append(el('p',query?'没有匹配的记录':'暂无观看记录',{className:'muted empty-box'}));return;}
  for(const r of visible.slice(0,limit)){const entry=installed.find(p=>p.meta.id===r.pluginId);
    const row=button('',async()=>{
      const source=workers.get(r.pluginId)||await load(entry);
      if(sequence===generation)await detail(r.id,source,r);
    });
    row.className='history-row';
    row.setAttribute('aria-label',r.title+' · '+r.label+' · '+entry.meta.name);
    const thumb=el('span',undefined,{className:'history-thumb'});thumb.append(cover(r,r.pluginId));
    const copy=el('span',undefined,{className:'history-copy'});
    copy.append(el('strong',r.title),el('small',r.label+' · '+entry.meta.name));
    if(r.duration>0&&r.position>0){
      const bar=el('span',undefined,{className:'progress'}),fill=el('i');
      fill.style.width=Math.min(100,Math.round(r.position/r.duration*100))+'%';
      bar.append(fill);copy.append(bar);
    }
    row.append(thumb,copy,el('span','›',{className:'chevron',ariaHidden:'true'}));
    section.append(swipeable(row,()=>{
      const old=watched;watched=watched.filter(x=>x!==r);write('history',watched);clearProgress(r);renderHistory(generation,limit,query);
      notify('已删除观看记录',()=>{watched=old;write('history',watched);write(progressKeyOf(r),r.position||0);renderHistory(generation,limit,query);});
    },'观看记录 '+r.title));
  }
  if(visible.length>limit){const more=button('加载更多记录（'+(visible.length-limit)+' 部）',()=>renderHistory(generation,limit+20,query));more.className='more-button';section.append(more);}
}
function updateShell(){
  const names={home:'首页',search:'搜索',plugins:'插件',settings:'我的',detail:'影片详情'};
  $('#page-title').textContent=names[view]||'插件';$('#source-switch').hidden=view!=='home';$('#refresh').hidden=view!=='home';
  $('#source-switch').setAttribute('aria-label','切换内容源：'+($('#source-label').textContent||'选择内容源'));
  document.body.dataset.view=view;
  $('#plugin-note').hidden=view!=='plugins';
  document.querySelectorAll('nav button').forEach(b=>b.dataset.view===(view==='detail'?'home':view)?b.setAttribute('aria-current','page'):b.removeAttribute('aria-current'));
}
function empty(title,body){const box=el('div',undefined,{className:'empty'});box.append(el('h2',title),el('p',body));content.append(box);}
async function show(next,{push=true,restore=false}={}){
  if(view&&view!==next)scrollPositions[view]=window.scrollY;
  stopSearch();stopPlayback();closeSheet();covers.reset();
  const previous=view;view=next;const generation=++sequence;
  content.querySelector('video')?.pause();content.replaceChildren();tell('');
  updateShell();
  if(push&&previous!==next)history.pushState({view:next},'','#'+next);
  if(!restore)window.scrollTo(0,0);
  if(view==='plugins')await pluginPage(generation);
  else if(view==='settings'){
    content.append(el('section',undefined,{id:'my-favorites'}),el('section',undefined,{id:'my-history'}));
    renderFavorites();renderHistory(generation);
    content.append(themeControl(),matureControl());
  }
  else if(view==='search')searchPage(generation);
  else if(!active){empty('从一个内容源开始','导入订阅或插件，建立你的片库。');const add=button('添加内容源',()=>show('plugins'),true);add.classList.add('empty-action');content.append(add);}
  else if(!active.methods.includes('home.getSections'))empty('此来源没有首页','可尝试搜索。');
  else{
    const sourceId=active.entry.meta.id;
    const filters=el('div',undefined,{className:'filters',role:'group',ariaLabel:'内容分区'}),banner=el('div',undefined,{className:'home-banner'}),sections=[];
    let selected=homeFilters[sourceId]??null;const filterButtons=[];
    const filterSection=index=>{
      if(index!==null&&index>=sections.length)index=null;
      selected=index;homeFilters[sourceId]=index;
      banner.hidden=index!==null;
      sections.forEach((node,i)=>node.hidden=index!==null&&i!==index);
      filterButtons.forEach((b,i)=>b.setAttribute('aria-pressed',String((i===0?null:i-1)===index)));
      if(index!==null)filterButtons[index+1]?.scrollIntoView({block:'nearest',inline:'center'});
    };
    const all=button('推荐',()=>filterSection(null));all.setAttribute('aria-pressed','true');filters.append(all);filterButtons.push(all);
    content.append(filters,banner);
    const seenSections=new Set();
    const renderPage=(page,cursor,showMore=true)=>{
      let added=0;
      for(const section of page.items||[]){
        // Some plugins ignore the cursor and return the first page again;
        // never render a section that is already on the page.
        const key=(section.title||'')+'|'+(section.items||[]).map(item=>item.id).join(',');
        if(seenSections.has(key))continue;
        seenSections.add(key);added++;
        const index=sections.length,box=el('section',undefined,{className:'content-section'});
        const tab=button(section.title||'精选',()=>filterSection(index));filterButtons.push(tab);filters.append(tab);sections.push(box);
        const head=el('div',undefined,{className:'section-head'});head.append(el('h2',section.title||'精选'));
        if((section.items||[]).length)head.append(el('span',section.items.length+' 部',{className:'section-count'}));
        box.append(head);
        const items=section.items||[];
        if(!banner.children.length&&items.length){banner.dataset.mediaId=items[0].id;renderCards(items.slice(0,1),banner,{featured:true});}
        renderCards(items,box);
        for(const card of box.querySelectorAll('.media-card'))if(card.querySelector('[data-favorite]').dataset.favorite===banner.dataset.mediaId)card.classList.add('banner-duplicate');
        content.append(box);
      }
      filterSection(selected);
      if(showMore&&page.next&&added&&page.next!==cursor){const more=button('加载更多分区',async()=>{await home(page.next);more.remove();});more.classList.add('more-button');content.append(more);}
      if(!(page.items||[]).length&&!cursor)empty('暂无内容','可尝试搜索或更换来源。');
      tell('');
    };
    const home=async cursor=>{
      const source=active;
      if(!cursor&&!forceHomeRefresh){
        const hit=homeCache.get(sourceId);
        if(hit&&Date.now()-hit.at<180000){hit.pages.forEach((page,index)=>renderPage(page,index?hit.pages[index-1].next:null,index===hit.pages.length-1));return;}
      }
      const skeleton=cursor?null:skeletonGrid(6);
      if(skeleton)content.append(skeleton);
      tell('正在读取内容…');
      try{
        const page=await invoke('home.getSections',{cursor,limit:30});
        if(generation!==sequence||source!==active)return;
        const hit=homeCache.get(sourceId);
        if(!cursor||!hit)homeCache.set(sourceId,{at:Date.now(),pages:[page]});
        else hit.pages.push(page);
        renderPage(page,cursor);
      }finally{skeleton?.remove();}
    };
    await home();
  }
  if(restore&&generation===sequence)requestAnimationFrame(()=>window.scrollTo(0,scrollPositions[next]||0));
}
function searchPage(generation){
  const entries=installed.filter(canBrowse);
  const form=el('form',undefined,{className:'search-form'});
  const input=el('input',undefined,{type:'search',placeholder:'搜索影片、剧集',ariaLabel:'搜索关键词',enterKeyHint:'search',autocomplete:'off'});
  const bar=el('div',undefined,{className:'search-bar'}),results=el('div',undefined,{className:'search-results'});
  const clear=el('button','×',{type:'button',className:'search-clear',ariaLabel:'清除搜索'});clear.hidden=true;
  clear.onclick=()=>{input.value='';clear.hidden=true;input.focus();};
  input.oninput=()=>{clear.hidden=!input.value;};
  bar.append(input,clear,el('button','搜索',{type:'submit',className:'primary'}));
  let mode=savedSearch?.mode||'all';
  const custom=new Set(savedSearch?.custom||[]);
  if(mode==='current'&&!active)mode='all';
  if(mode==='custom'&&!custom.size)mode='all';
  const chips=el('div',undefined,{className:'scope-chips',role:'group',ariaLabel:'搜索范围'});
  const summary=el('p','',{className:'scope-summary muted'});
  const chipDefs=[['all','全部可用插件'],['current','当前插件'],['custom','多选来源']];
  const chipButtons=new Map();
  const syncChips=()=>{
    for(const [value,b] of chipButtons)b.setAttribute('aria-pressed',String(mode===value));
    summary.textContent=mode==='custom'
      ?'已选：'+entries.filter(e=>custom.has(e.meta.id)).map(e=>e.meta.name).join('、')
      :mode==='current'&&active?'只搜索 '+active.entry.meta.name:'按插件顺序逐个搜索，滚动到底部继续';
  };
  for(const [value,name] of chipDefs){
    const chip=button(name,()=>{
      if(value!=='custom'){mode=value;syncChips();return;}
      const rows=entries.map(entry=>{
        const label=el('label',undefined,{className:'plugin-pick'});
        const check=el('input',undefined,{type:'checkbox',checked:custom.has(entry.meta.id)});
        check.onchange=()=>{check.checked?custom.add(entry.meta.id):custom.delete(entry.meta.id);};
        const copy=el('span');copy.append(el('strong',entry.meta.name));
        label.append(check,copy);return label;
      });
      if(!rows.length)rows.push(el('p','还没有可用插件，先导入订阅或插件。',{className:'muted'}));
      rows.push(button('确定',()=>{
        if(!custom.size)throw Error('请至少选择一个来源');
        mode='custom';closeSheet();syncChips();
      },true));
      showSheet('选择搜索来源',rows);
    });
    chip.className='scope-chip';
    if(value==='current')chip.disabled=!active;
    chipButtons.set(value,chip);chips.append(chip);
  }
  form.append(bar,chips,summary);content.append(form,results);syncChips();
  let turn=0;
  // Coming back to search re-renders the last results from memory instead of
  // re-running every plugin through the proxy.
  if(savedSearch?.query){
    input.value=savedSearch.query;clear.hidden=false;
    for(const group of savedSearch.groups){
      const section=el('section');section.append(el('h2',group.name));
      if(group.items.length)renderCards(group.items,section,{pluginId:group.pluginId,append:true});
      else if(group.empty)section.append(el('p','没有匹配内容'));
      if(group.error)section.append(el('p',group.error,{className:'error'}));
      results.append(section);
    }
    const tail=el('button',savedSearch.complete?'已显示全部结果':'继续搜索',{type:'button',className:'more-button'});
    tail.disabled=savedSearch.complete;
    tail.onclick=()=>form.requestSubmit();
    results.append(tail);
  }
  form.onsubmit=async event=>{
    event.preventDefault();const query=input.value.trim();if(!query)return;
    stopSearch();
    const ticket=++turn,live=()=>generation===sequence&&ticket===turn;
    covers.reset();results.replaceChildren();tell('正在搜索…');
    const selected=entries.filter(e=>mode==='all'||(mode==='current'&&e===active?.entry)||(mode==='custom'&&custom.has(e.meta.id)));
    if(!selected.length){tell('没有可搜索的插件');return;}
    const record={query,mode,custom:[...custom],groups:[],complete:false};
    savedSearch=record;
    const skeleton=skeletonGrid(4);results.append(skeleton);
    const tail=el('button','继续搜索',{type:'button',className:'more-button'});results.append(tail);
    tail.onclick=()=>run(async()=>{emptyPages=0;await pump(true);});
    let index=0,current=null,busy=false,emptyPages=0,cancelled=false;
    const needed=()=>tail.getBoundingClientRect().top<innerHeight-80;
    const observer=new IntersectionObserver(()=>pump(),{rootMargin:'0px 0px -80px 0px'});
    stopSearch=()=>{cancelled=true;observer.disconnect();};
    const pump=async(force=false)=>{
      if(cancelled||!live()||busy||index>=selected.length||(!force&&(!needed()||emptyPages>=12)))return;
      busy=true;tail.disabled=true;tail.textContent='正在搜索…';
      try{
        while(!cancelled&&live()&&index<selected.length&&(force||needed())&&emptyPages<12){
          force=false;
          const entry=selected[index];
          if(!current){
            const group=el('section');results.insertBefore(group,tail);
            const saved={name:entry.meta.name,pluginId:entry.meta.id,items:[],empty:false,error:''};
            record.groups.push(saved);
            current={group,saved,cursor:undefined,seen:new Set(),cursors:new Set(),handle:null,count:0};
          }
          try{
            current.handle||=workers.get(entry.meta.id)||await load(entry);
            if(cancelled||!live())return;
            if(!current.handle.methods.includes('search.search')){index++;current=null;continue;}
            const remaining=selected.length>1?20-current.count:Infinity;
            const page=await current.handle.call('call',{method:'search.search',params:{query,cursor:current.cursor,limit:Math.min(12,remaining)}});
            if(cancelled||!live())return;
            skeleton.remove();
            const fresh=(page.items||[]).filter(item=>{if(current.seen.has(item.id))return false;current.seen.add(item.id);return true;})
              .sort((a,b)=>relevance(b.title||b.id,query)-relevance(a.title||a.id,query)).slice(0,remaining);
            // Rank only incoming results: moving previously displayed cards breaks the reader's position.
            if(!current.group.children.length)current.group.append(el('h2',entry.meta.name));
            renderCards(fresh,current.group,{pluginId:entry.meta.id,append:true});
            current.saved.items.push(...fresh);
            current.count+=fresh.length;
            emptyPages=fresh.length?0:emptyPages+1;
            if(current.count>=20&&selected.length>1||!page.next||current.cursors.has(page.next)){
              if(!current.seen.size){current.group.append(el('p','没有匹配内容'));current.saved.empty=true;}
              index++;current=null;
            }else{current.cursors.add(page.next);current.cursor=page.next;}
          }catch(error){
            if(cancelled||!live())return;
            skeleton.remove();
            const text=entry.meta.name+' · '+error.message;
            current.group.append(el('p',text,{className:'error'}));
            current.saved.error=text;
            index++;current=null;emptyPages++;
          }
          // Let the grid take its new height before deciding whether another request is needed.
          await new Promise(resolve=>requestAnimationFrame(resolve));
        }
      }finally{
        busy=false;
        if(!cancelled&&live()){
          const complete=index>=selected.length;
          record.complete=complete;
          tail.disabled=complete;tail.textContent=complete?'已显示全部结果':'继续搜索';
          if(complete){observer.disconnect();skeleton.remove();}
          tell(index>=selected.length&&!results.querySelector('section')?'没有可搜索的插件':'');
          if(index<selected.length&&emptyPages<12)requestAnimationFrame(()=>pump());
        }
      }
    };
    observer.observe(tail);await pump(true);
  };
}
async function detail(id,source=active,resume=null){
  stopSearch();stopPlayback();assertConsent(source?.entry);
  if(view&&view!=='detail')scrollPositions[view]=window.scrollY;
  const generation=++sequence,returnView=view==='detail'?'home':view;view='detail';updateShell();
  history.pushState({view:'detail',returnView},'','#detail');
  closeSheet();covers.reset();window.scrollTo(0,0);
  const cacheKey=source.entry.meta.id+'\n'+id,hit=detailCache.get(cacheKey);
  let data;
  if(hit&&Date.now()-hit.at<300000)data=hit.data;
  else{
    const skeleton=el('div',undefined,{className:'detail-skeleton'});
    skeleton.append(el('span',undefined,{className:'skeleton-cover'}),el('span',undefined,{className:'skeleton-line'}),el('span',undefined,{className:'skeleton-line short'}));
    content.replaceChildren(skeleton);tell('正在读取详情…');
    try{data=await source.call('call',{method:'media.getDetail',params:{id}});}
    catch(e){if(generation===sequence&&history.state?.view==='detail')history.back();throw e;}
    if(generation!==sequence)return;
    detailCache.set(cacheKey,{at:Date.now(),data});
  }
  const bar=el('div',undefined,{className:'detail-actions'});
  bar.append(button('← 返回'+({search:'搜索',settings:'我的'}[returnView]||'首页'),()=>{
    if(history.state?.view==='detail')history.back();
    else show(returnView,{restore:true});
  }),favoriteButton({...data,id},source.entry.meta.id,true));
  const choices=el('div',undefined,{className:'playback-choices'}),video=el('video',undefined,{controls:true,playsInline:true,preload:'metadata'});
  const playerWrap=el('div',undefined,{className:'player-wrap'}),danmakuLayer=el('div',undefined,{className:'danmaku-layer',ariaHidden:'true'});
  const exitPseudo=button('退出全屏',()=>setPseudo(false));
  exitPseudo.className='pseudo-exit';exitPseudo.hidden=true;
  let pseudoTimer=null;
  const showExit=()=>{exitPseudo.classList.remove('idle');
    clearTimeout(pseudoTimer);pseudoTimer=setTimeout(()=>exitPseudo.classList.add('idle'),3500);};
  const setPseudo=on=>{
    const changed=playerWrap.classList.contains('pseudo-full')!==on;
    playerWrap.classList.toggle('pseudo-full',on);
    exitPseudo.hidden=!on;
    document.body.classList.toggle('pseudo-lock',on);
    if(on)showExit();else{clearTimeout(pseudoTimer);exitPseudo.classList.remove('idle');}
    if(changed)requestAnimationFrame(()=>danmaku.refresh());
  };
  playerWrap.addEventListener('click',()=>{if(playerWrap.classList.contains('pseudo-full'))showExit();});
  playerWrap.append(video,danmakuLayer,exitPseudo);playerWrap.hidden=true;
  const danmaku=createDanmaku(danmakuLayer,video);
  video.addEventListener('pause',()=>danmaku.syncPause());
  video.addEventListener('play',()=>danmaku.syncPause());
  const hero=el('div',undefined,{className:'detail-hero'});
  if(data.backdrop||data.cover)hero.append(cover({...data,id},source.entry.meta.id));
  const heroCopy=el('div',undefined,{className:'detail-hero-copy'});
  heroCopy.append(el('h2',data.title));
  const heroMeta=[data.year,data.rating?String(data.rating):'',data.badge||data.remark].filter(Boolean).join(' · ');
  if(heroMeta)heroCopy.append(el('small',heroMeta));
  hero.append(heroCopy);
  content.replaceChildren(bar,hero,playerWrap);
  if(data.description){
    const description=el('div',undefined,{className:'description'});
    const text=el('p',data.description,{id:'film-description',className:'muted description-clamped'});
    const toggle=button('',()=>{
      const collapsed=text.classList.toggle('description-clamped');
      toggle.setAttribute('aria-label',collapsed?'展开简介':'收起简介');toggle.setAttribute('aria-expanded',String(!collapsed));
    });
    toggle.className='description-toggle';toggle.setAttribute('aria-label','展开简介');
    toggle.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    toggle.setAttribute('aria-controls','film-description');toggle.setAttribute('aria-expanded','false');
    toggle.hidden=true;description.append(text,toggle);content.append(description);
    requestAnimationFrame(()=>{if(generation===sequence)toggle.hidden=text.scrollHeight<=text.clientHeight+1;});
  }
  const nextEpisode=button('下一集',()=>advance()),previousEpisode=button('上一集',()=>previous());
  nextEpisode.hidden=previousEpisode.hidden=true;
  const controls=el('div',undefined,{className:'playback-controls'}),actions=el('div',undefined,{className:'row'});
  const episodeNav=el('div',undefined,{className:'episode-nav'});
  episodeNav.append(previousEpisode,nextEpisode);
  controls.append(episodeNav,choices);content.append(controls,actions);tell('');
  let playbackSeq=0,sessionId=null,advance=()=>{},previous=()=>{},resumeButton,hls=null;
  const release=()=>{if(sessionId){api('playback',{action:'release',id:sessionId}).catch(()=>{});sessionId=null;}};
  let subtitleUrls=[];
  const clearSubtitles=()=>{for(const url of subtitleUrls)URL.revokeObjectURL(url);subtitleUrls=[];video.querySelectorAll('track').forEach(t=>t.remove());};
  const detach=()=>{if(hls){hls.destroy();hls=null;}setPseudo(false);danmaku.stop();clearSubtitles();video.pause();video.removeAttribute('src');video.load();};
  stopPlayback=()=>{++playbackSeq;detach();release();};
  video.onerror=async()=>{if(!video.getAttribute('src')||generation!==sequence)return;const id=sessionId;let text=videoError(video.error);if(id){try{const status=await api('playback',{action:'status',id});if(status.errorDetail)text=status.errorDetail.message;}catch{}}if(generation===sequence&&id===sessionId)tell(text+'；可重新选择分集或切换线路。',true);};
  for(const list of data.playlists||[]){content.append(el('h3',list.label||'播放列表'));
    const rangeBar=el('div',undefined,{className:'episode-ranges',role:'group',ariaLabel:'分集范围'});
    const episodes=el('div',undefined,{className:'episodes'});content.append(rangeBar,episodes);
    const buttons=[];let cursor=list.next,more,fetchMore,rangeStart=0;
    const renderRanges=()=>{
      rangeBar.replaceChildren();
      if(buttons.length<=60){rangeBar.hidden=true;buttons.forEach(b=>b.hidden=false);return;}
      rangeBar.hidden=false;
      const size=50;
      for(let start=0;start<buttons.length;start+=size){
        const end=Math.min(start+size,buttons.length);
        const tab=button((start+1)+'–'+end,()=>{rangeStart=start;renderRanges();});
        tab.className='quality-option';tab.setAttribute('aria-pressed',String(start===rangeStart));
        rangeBar.append(tab);
      }
      buttons.forEach((b,i)=>b.hidden=i<rangeStart||i>=rangeStart+size);
    };
    const add=items=>{for(const ep of items){
      const rawLabel=ep.label||ep.title||String(ep.index);
      const dateLabel=/^(?:第)?(\d{4})(\d{2})(\d{2})(?:期)?$/.exec(rawLabel);
      const month=dateLabel?Number(dateLabel[2]):0,day=dateLabel?Number(dateLabel[3]):0;
      const label=month>=1&&month<=12&&day>=1&&day<=31?month+'月'+day+'日':rawLabel;
      const b=button(label,async()=>{
      const index=buttons.indexOf(b);
      const next=()=>buttons.slice(index+1).find(candidate=>!candidate.disabled);
      const before=buttons.slice(0,index).reverse().find(candidate=>!candidate.disabled);
      previousEpisode.hidden=!before;previous=()=>before?.click();
      nextEpisode.hidden=!next()&&!cursor;
      advance=async()=>{const stamp=playbackSeq;if(!next()&&cursor&&fetchMore)await fetchMore();if(generation===sequence&&stamp===playbackSeq){nextEpisode.hidden=!next()&&!cursor;next()?.click();}};
      document.querySelectorAll('.episodes button.playing').forEach(other=>{other.classList.remove('playing');other.removeAttribute('aria-current');});
      b.classList.add('playing');b.setAttribute('aria-current','true');
      video.onended=null;video.onplaying=null;video.ontimeupdate=null;video.onpause=null;
      const turn=++playbackSeq;release();playerWrap.hidden=true;detach();choices.replaceChildren();actions.replaceChildren();tell('正在解析播放地址…');
      const resolved=await source.call('call',{method:'media.resolvePlayback',params:{mediaId:id,episodeId:ep.id,playlistId:list.id,reason:'play',codecs:media.codecs}});
      if(generation!==sequence||turn!==playbackSeq)return;
      const progressKey='progress.'+source.entry.meta.id+'.'+id+'.'+ep.id;
      let qualityTurn=0;
      const present=async(info,provider,isResolver=false,inherited)=>{
        const subtitles=(info.subtitles?.length?info.subtitles:inherited?.subtitles)||[];
        const danmakuUrl=info.danmaku?.url||inherited?.danmakuUrl;
        if(generation!==sequence||turn!==playbackSeq)return;
        const candidates=(info.streams||[]).map(stream=>({stream,issue:isResolver&&stream.kind==='page'?'解析器不能继续返回网页':streamIssue(stream,provider.entry.meta.defaultHeaders,media.formats)}));
        const valid=candidates.filter(c=>!c.issue).map(c=>c.stream);
        if(!valid.length)throw Error(candidates.length?[...new Set(candidates.map(c=>c.issue))].join('；'):'来源没有返回播放地址');
        choices.replaceChildren();
        const group=el('div',undefined,{className:'quality-options',role:'group',ariaLabel:'播放线路'});
        const optionButtons=valid.map((stream,i)=>{
          const option=button(stream.label||(stream.kind==='page'?'网页线路':stream.kind==='external'?'外部播放':stream.format)+' '+(i+1),()=>play(i));
          option.className='quality-option';option.setAttribute('aria-pressed',String(i===0));
          group.append(option);return option;
        });
        choices.append(group);
        // Subtitles: fetched through the bridge (sources send no CORS
        // headers), SRT converted to WebVTT for the <track> element.
        let subtitleChoice=defaultSubtitleIndex(subtitles);
        const applySubtitles=async()=>{
          clearSubtitles();
          if(subtitleChoice<0||!subtitles[subtitleChoice])return;
          const sub=subtitles[subtitleChoice],qualityAtStart=qualityTurn;
          try{
            const {text}=await downloadTextCached(sub.url);
            if(generation!==sequence||turn!==playbackSeq||qualityAtStart!==qualityTurn)return;
            const vtt=isVtt(text)?text:srtToVtt(text);
            const url=URL.createObjectURL(new Blob([vtt],{type:'text/vtt'}));
            subtitleUrls.push(url);
            const track=el('track',undefined,{kind:'subtitles',label:sub.label||sub.language||'字幕',srclang:sub.language||'zh-Hans',src:url,default:true});
            video.append(track);
            if(track.track)track.track.mode='showing';
          }catch{/* subtitles are optional; playback continues */}
        };
        {
          const subRow=el('div',undefined,{className:'subtitle-row'});
          const select=el('select',undefined,{ariaLabel:'字幕',className:'subtitle-select'});
          select.append(el('option',subtitles.length?'无字幕':'无可用字幕',{value:'-1'}));
          subtitles.forEach((sub,i)=>select.append(el('option',sub.label||sub.language||'字幕 '+(i+1),{value:String(i)})));
          select.value=String(subtitleChoice);
          select.disabled=!subtitles.length;
          select.onchange=()=>{subtitleChoice=Number(select.value);applySubtitles();};
          subRow.append(el('span','字幕',{className:'subtitle-label'}),select);
          if(danmakuUrl){
            const toggle=button(read('danmakuOn',true)?'弹幕开':'弹幕关',()=>{
              const on=toggle.textContent!=='弹幕开';
              toggle.textContent=on?'弹幕开':'弹幕关';write('danmakuOn',on);danmaku.setEnabled(on);
            });
            toggle.className='quality-option danmaku-toggle';
            const pseudo=button('弹幕全屏',()=>setPseudo(true));
            pseudo.className='quality-option';
            subRow.append(toggle,pseudo);
          }
          choices.append(subRow);
        }
        const play=async(index=0)=>{
          optionButtons.forEach((option,i)=>option.setAttribute('aria-pressed',String(i===index)));
          const quality=++qualityTurn,stream=valid[index];release();detach();playerWrap.hidden=true;hero.hidden=false;actions.replaceChildren();tell('');
          if(stream.kind==='page'||stream.kind==='external'){
            const url=externalURL(stream.url),link=el('a','打开来源网页',{href:url,target:'_blank',rel:'noopener noreferrer',className:'primary'});actions.append(link);
            if(stream.kind==='external'){actions.prepend(el('p','此线路需在来源网站或外部应用中播放。'));return;}
            const resolvers=matchingResolvers(stream,installed.filter(e=>!needsConsent(e)));
            actions.prepend(el('p',resolvers.length?'选择已安装的解析器，或打开来源网页。':'此线路返回网页，未安装匹配的解析器。可打开原网页播放，或选择其他线路。'));
            for(const entry of resolvers)actions.append(button('使用 '+entry.meta.name,async()=>{
              const resolver=await load(entry);if(generation!==sequence||turn!==playbackSeq||quality!==qualityTurn)return;
              const result=await resolver.call('call',{method:'resolver.resolve',params:{url,headers:resolverHeaders(provider.entry.meta.defaultHeaders,stream.headers),reason:'play',codecs:media.codecs}});
              if(generation===sequence&&turn===playbackSeq&&quality===qualityTurn)await present(result,resolver,true,{subtitles,danmakuUrl});
            }));return;
          }
          tell('正在准备播放…');const prepared=await preparePlayback(stream,provider.entry,data=>api('playback',data));
          if(quality!==qualityTurn||generation!==sequence||turn!==playbackSeq){if(prepared.id)api('playback',{action:'release',id:prepared.id}).catch(()=>{});return;}
          if(prepared.kind){await present({streams:[prepared]},provider,isResolver,{subtitles,danmakuUrl});return;}
          sessionId=prepared.id;hero.hidden=true;playerWrap.hidden=false;
          // Safari's native HLS rejects segments served as
          // application/octet-stream (PPnix IPFS gateways) and never
          // retries flaky gateways; hls.js over MSE does both, like the
          // official PPnix player. Fall back to native when MSE is absent.
          const Hls=stream.format==='hls'?await loadHls():null;
          if(quality!==qualityTurn||generation!==sequence||turn!==playbackSeq)return;
          if(Hls&&Hls.isSupported()){
            // iOS Safari uses ManagedMediaSource: it needs remote playback
            // disabled, and the transmux worker can stall there, so attach
            // first and load only once the media is attached.
            video.disableRemotePlayback=true;
            // Segments are fetched in range chunks through the bridge:
            // a plain forwarded XHR follows cross-origin redirects to
            // IPFS gateways without CORS headers and fails, while a
            // whole segment can exceed the proxy script's ~1 MB body cap.
            class ChunkLoader extends Hls.DefaultConfig.loader{
              load(context,config,callbacks){
                if(!/fragment/.test(context.type||''))return super.load(context,config,callbacks);
                const start=context.rangeStart||0,end=context.rangeEnd||0,chunk=458752;
                // IPFS segments: fetch directly from CORS-enabled public
                // gateways (Range supported, measured 206 + ACAO:*); the
                // proxy script's own HTTP client stalls on PPnix's gateway
                // redirect chain, and a forwarded XHR dies on CORS. Each
                // chunk tries gateways in turn with a hard timeout and
                // resumes at the same offset; the bridge is last resort.
                const cid=/\/ipfs\/([a-z0-9]+)/i.exec(decodeURIComponent(context.url));
                const sources=cid?['https://ipfs.filebase.io/ipfs/'+cid[1],
                  'https://gateway.pinata.cloud/ipfs/'+cid[1],context.url]:[context.url];
                let aborted=false;const controllers=new Set();
                this.abort=()=>{aborted=true;for(const c of controllers)c.abort();};
                const stats={trequest:performance.now(),tfirst:0,tload:0,loaded:0,total:0};
                // Direct gateway chunks can be large (no proxy body cap);
                // bridge chunks stay under the script's ~1 MB cap.
                const chunkFor=source=>source<sources.length-1||!cid?1048576:458752;
                const fetchChunk=async(offset,want,state)=>{
                  for(let failures=0;;){
                    const source=state.source;
                    const controller=new AbortController();controllers.add(controller);
                    const timer=setTimeout(()=>controller.abort(),9000);
                    try{
                      const res=await fetch(sources[source],{headers:{Range:'bytes='+offset+'-'+(offset+want-1)},signal:controller.signal});
                      if(!res.ok&&res.status!==206)throw Error('HTTP '+res.status);
                      const buf=new Uint8Array(await res.arrayBuffer());
                      if(!stats.tfirst)stats.tfirst=performance.now();
                      // Remember the gateway that answered first; later
                      // segments (and seeks) start there instead of
                      // re-probing a slow gateway every time.
                      if(cid)window.__ppsGateway=source;
                      return {buf,total:Number(/\/(\d+)$/.exec(res.headers.get('content-range')||'')?.[1])||0,whole:res.status===200};
                    }catch(error){
                      if(aborted)throw error;
                      if(++failures>sources.length*2)throw error;
                      state.source=(state.source+1)%sources.length;
                    }finally{clearTimeout(timer);controllers.delete(controller);}
                  }
                };
                const step=async()=>{
                  const state={source:cid&&window.__ppsGateway<sources.length?window.__ppsGateway:0};
                  let total=end>start?end:0;
                  // First chunk reveals the segment size; remaining chunks
                  // then download in parallel so a seek does not wait for
                  // a whole segment fetched one 448 KB piece at a time.
                  const firstWant=total?Math.min(chunkFor(state.source),total-start):chunkFor(state.source);
                  const first=await fetchChunk(start,firstWant,state);
                  if(aborted)return;
                  if(first.whole||!first.buf.length){stats.loaded=first.buf.length;stats.tload=performance.now();stats.total=stats.loaded;callbacks.onSuccess({url:context.url,data:first.buf},stats,context,null);return;}
                  if(!total&&first.total)total=start+first.total;
                  const parts=new Map([[start,first.buf]]);stats.loaded=first.buf.length;
                  let offset=start+first.buf.length;
                  if(total&&offset<total){
                    const jobs=[];
                    while(offset<total){
                      const want=Math.min(chunkFor(state.source),total-offset),at=offset;
                      jobs.push({at,want});offset+=want;
                    }
                    let next=0;
                    const worker=async()=>{
                      while(next<jobs.length&&!aborted){
                        const job=jobs[next++];
                        const part=await fetchChunk(job.at,job.want,state);
                        parts.set(job.at,part.buf);stats.loaded+=part.buf.length;
                      }
                    };
                    await Promise.all([worker(),worker(),worker()]);
                  }else if(!total){
                    // Unknown size and a full first chunk: keep pulling
                    // sequentially until a short read ends the segment.
                    let last=first.buf.length;
                    while(!aborted&&last>=firstWant){
                      const part=await fetchChunk(offset,chunkFor(state.source),state);
                      if(!part.buf.length)break;
                      parts.set(offset,part.buf);stats.loaded+=part.buf.length;offset+=part.buf.length;last=part.buf.length;
                      if(part.whole)break;
                    }
                  }
                  if(aborted)return;
                  const data=new Uint8Array(stats.loaded);let at=0;
                  for(const key of [...parts.keys()].sort((a,b)=>a-b)){const part=parts.get(key);data.set(part,at);at+=part.length;}
                  stats.tload=performance.now();stats.total=stats.loaded;
                  callbacks.onSuccess({url:context.url,data},stats,context,null);
                };
                step().catch(error=>{if(!aborted)callbacks.onError({code:0,text:String(error&&error.message||error)},context,null,stats);});
              }
            }
            hls=new Hls({enableWorker:false,fLoader:ChunkLoader,maxBufferLength:30,backBufferLength:30,startFragPrefetch:true,fragLoadingMaxRetry:6,manifestLoadingMaxRetry:4,levelLoadingMaxRetry:4});
            hls.on(Hls.Events.ERROR,(event,data)=>{if(data.fatal&&generation===sequence&&turn===playbackSeq&&quality===qualityTurn)tell('视频解码失败（'+data.details+'）：可重新选择分集或切换线路。',true);});
            hls.on(Hls.Events.MEDIA_ATTACHED,()=>hls.loadSource(prepared.url));
            hls.attachMedia(video);
          }else video.src=prepared.url;
          const record=()=>{if(generation!==sequence||turn!==playbackSeq)return;
            const pluginId=source.entry.meta.id;
            watched=[{pluginId,id,title:data.title,cover:data.cover,backdrop:data.backdrop,episodeId:ep.id,playlistId:list.id,label:rawLabel,at:Date.now(),position:Math.floor(video.currentTime||0),duration:Math.floor(video.duration||0)},...watched.filter(r=>r.pluginId!==pluginId||r.id!==id)].slice(0,100);
            write('history',watched);
          };
          video.onplaying=record;
          video.onended=()=>{write(progressKey,0);run(advance);};
          video.onloadedmetadata=()=>{const t=read(progressKey,0);if(t>0&&t<video.duration-5)video.currentTime=t;};tell('');applySubtitles();
          if(danmakuUrl){danmaku.setEnabled(read('danmakuOn',true));
            downloadTextCached(danmakuUrl).then(({text})=>{
              if(generation!==sequence||turn!==playbackSeq||quality!==qualityTurn)return;
              danmaku.load(parseDanmaku(text));danmaku.start();
            }).catch(()=>{});}
          try{await video.play();}catch(e){if(e.name==='NotAllowedError')tell('地址已就绪，点击播放器开始播放');else if(e.name!=='AbortError'&&!video.error)tell(e.message,true);}
        };
        let lastProgressWrite=0;
        const saveProgress=force=>{
          const now=Date.now();
          if(video.currentTime<=0||(!force&&now-lastProgressWrite<5000))return;
          lastProgressWrite=now;
          write(progressKey,Math.floor(video.currentTime));
          const entry=watched.find(r=>r.pluginId===source.entry.meta.id&&r.id===id);
          if(entry){entry.position=Math.floor(video.currentTime);entry.duration=Math.floor(video.duration||0);write('history',watched);}
        };
        video.ontimeupdate=()=>saveProgress(false);
        video.onpause=()=>saveProgress(true);
        await play(0);
      };await present(resolved,source);
    });b.title=rawLabel;if(ep.locked){b.disabled=true;b.title=ep.lockReason||'不可播放';}buttons.push(b);episodes.append(b);if(resume?.playlistId===list.id&&resume.episodeId===ep.id)resumeButton=b;}renderRanges();};add(list.episodes||[]);
    if(cursor&&source.methods.includes('media.listEpisodes')){let pending;fetchMore=()=>pending??=(async()=>{const page=await source.call('call',{method:'media.listEpisodes',params:{mediaId:id,playlistId:list.id,cursor,limit:50}});if(generation!==sequence)return;add(page.items||[]);cursor=page.next!==cursor?page.next:null;if(!cursor)more.remove();})().finally(()=>pending=null);more=button('更多分集',fetchMore);more.classList.add('more-button');content.append(more);
      if(resume?.playlistId===list.id)for(let pages=0;!resumeButton&&cursor&&pages<20&&generation===sequence;pages++)await fetchMore();
    }else cursor=null;
  }
  if(generation===sequence&&resumeButton){
    const idx=[...document.querySelectorAll('.episodes button')].indexOf(resumeButton);
    resumeButton.hidden=false;resumeButton.click();
  }
}
async function install(code,settings={},options={}){
  if(new TextEncoder().encode(code).length>2097152)throw Error('插件超过 2 MiB');
  const entry={code,settings,source:options.source};await load(entry,{inspect:true});
  const index=installed.findIndex(x=>x.meta.id===entry.meta.id),previous=installed[index];
  checkIdentity(entry.meta,options.expected,previous);
  if(index>=0)entry.settings={...installed[index].settings,...settings};
  let handle;
  try{if(needsConsent(entry))entry.status='disabled';else{handle=await load(entry);entry.status='ready';}}
  catch(e){if(previous&&previous.status==='ready'){throw Error('更新未启用，保留已安装插件：'+e.message);}entry.status='incompatible';entry.error=e.message;}
  if(index>=0)installed[index]=entry;else installed.push(entry);
  write('plugins',installed);invalidateData();if(active?.entry.meta.id===entry.meta.id)active=handle||null;
  if(options.batch){sourceOptions();return {status:entry.status,error:entry.error};}
  if(handle&&entry.meta.kind==='resolver'){sourceOptions();await show('plugins');tell('已成功');}
  else if(handle){write('active',entry.meta.id);active=handle;sourceOptions();await show('home');notify('已成功');}
  else{sourceOptions();await show('plugins');if(needsConsent(entry))tell('已成功');else tell('失败：'+entry.error,true);}
}
async function downloadText(url,maxBytes=2097152){
  let target=httpsURL(url);
  for(let hop=0;hop<=5;hop++){
    const response=await api('fetch',{url:target,maxBytes});
    if([301,302,303,307,308].includes(response.status)&&response.headers.location){if(hop===5)throw Error('下载重定向超过 5 次');target=httpsURL(response.headers.location,target);continue;}
    if(response.status<200||response.status>=300)throw Error('下载失败 HTTP '+response.status);
    return {text:response.data,url:target};
  }
}
// Subtitle and danmaku files are immutable per episode, but switching
// playback line re-runs play() and would re-download both through the
// proxy bridge every time. Cache the promise (dedupes concurrent calls
// too), keep only the most recent few, and never cache a failure.
// Subscriptions and plugins deliberately bypass this: they must be fresh.
const textCache=new Map();
function downloadTextCached(url){
  const hit=textCache.get(url);
  if(hit){textCache.delete(url);textCache.set(url,hit);return hit;}
  const pending=downloadText(url,2097152).catch(error=>{textCache.delete(url);throw error;});
  textCache.set(url,pending);
  while(textCache.size>6)textCache.delete(textCache.keys().next().value);
  return pending;
}
async function importURL(url){
  const source=httpsURL(url.trim());tell('正在读取订阅或插件…');const result=await downloadText(source);
  if(/^[\s\uFEFF]*[\[{]/.test(result.text))return previewSubscription(parseManifest(result.text.replace(/^\uFEFF/,''),result.url),source);
  await install(result.text,{}, {source:result.url});
}
function saveSubscription(url,manifest){return api('subscriptions',{action:'save',subscription:{url,name:manifest.name,lastChecked:Date.now()}});}
async function refreshSubscription(url){const result=await downloadText(url,1048576);const manifest=parseManifest(result.text.replace(/^\uFEFF/,''),result.url);await saveSubscription(url,manifest);previewSubscription(manifest,url);}
function previewSubscription(manifest,url,{push=true}={}){
  stopSearch();stopPlayback();closeSheet();covers.reset();++sequence;
  if(view&&view!=='plugins')scrollPositions[view]=window.scrollY;
  view='plugins';updateShell();window.scrollTo(0,0);content.replaceChildren();tell('');
  lastSubscription={manifest,url};
  if(push)history.pushState({view:'subscription'},'','#subscription');
  content.append(button('← 返回插件',()=>{
    if(history.state?.view==='subscription')history.back();
    else show('plugins',{restore:true});
  }),el('h2',manifest.name));
  const info=el('details',undefined,{className:'subscription-info'});info.append(el('summary','订阅信息'),el('p',manifest.description),el('p',url,{className:'muted'}));content.append(info);
  const picks=[],grid=el('div',undefined,{className:'plugin-grid subscription-picks'});content.append(grid);
  for(const item of manifest.plugins){const previous=installed.find(p=>p.meta.id===item.id);const comparison=previous?compareVersions(item.version,previous.meta.version):1;
    const label=el('label',undefined,{className:'plugin-pick'}),check=el('input',undefined,{type:'checkbox',checked:comparison>0,disabled:comparison<0});
    const state=!previous?'未安装':comparison>0?'可更新':comparison<0?'不可降级':(previous.status==='incompatible'?'待启用':'已安装');
    const copy=el('span'),stateLabel=el('small',item.version+' · '+state);copy.append(el('strong',item.name),stateLabel);
    label.append(check,copy);grid.append(label);picks.push({item,check,stateLabel});
  }
  const consent=el('input',undefined,{type:'checkbox'}),label=el('label','我信任并安装所选插件');label.prepend(consent);content.append(label);
  const results=el('div',undefined,{role:'status'}),actions=el('div',undefined,{className:'row'});
  actions.append(button('保存订阅',async()=>{await saveSubscription(url,manifest);notify('订阅已保存');}),button('导入所选插件',async()=>{
    if(!consent.checked)throw Error('请先确认信任所选插件');const selected=picks.filter(p=>p.check.checked&&!p.check.disabled).map(p=>p.item);if(!selected.length)throw Error('请至少选择一个插件');
    await saveSubscription(url,manifest);tell('');
    const summary=el('p','正在导入 0 / '+selected.length,{className:'import-summary'});
    const list=el('ul',undefined,{className:'import-results'}),rows=new Map();
    for(const item of selected){
      const row=el('li',undefined,{className:'import-row pending'});
      const mark=el('span','',{className:'import-mark',ariaHidden:'true'});
      const copy=el('span',undefined,{className:'import-copy'});copy.append(el('strong',item.name));
      const state=el('span','等待中',{className:'import-state'});
      row.append(mark,copy,state);list.append(row);rows.set(item.id,{row,mark,copy,state});
    }
    results.replaceChildren(summary,list);
    let done=0,failed=0;
    await importBatch(selected,async item=>{const entry=rows.get(item.id);entry.state.textContent='安装中…';const result=await downloadText(item.url);return install(result.text,{}, {source:result.url,expected:item,batch:true});},r=>{
      const success=['ready','disabled'].includes(r.status),pick=picks.find(p=>p.item.id===r.item.id);
      pick.stateLabel.textContent=r.item.version+' · '+(success?'已安装':'失败');
      if(success)pick.check.checked=false;else failed++;
      done++;summary.textContent=(done<selected.length?'正在导入 ':'导入完成 · 成功 '+(done-failed)+' / ')+done+(done<selected.length?' / '+selected.length:'')+(failed?' · 失败 '+failed:'');
      const entry=rows.get(r.item.id);
      entry.row.className='import-row '+(success?'ok':'bad');
      entry.mark.textContent=success?'✓':'✕';
      entry.state.textContent=success?'已安装':'失败';
      if(!success&&r.error)entry.copy.append(el('small',r.error,{className:'error'}));
    });
    sourceOptions();tell('');
  },true));content.append(actions,results);
}
function themeControl(){
  const row=el('div',undefined,{className:'theme-row'}),label=el('strong','主题',{id:'theme-label'}),group=el('div',undefined,{className:'theme-options',role:'group'});
  group.setAttribute('aria-labelledby','theme-label');
  for(const [value,name] of [['light','日间'],['dark','夜间'],['auto','自动']]){
    const option=button(name,()=>{window.PPSTheme.set(value);for(const button of group.children)button.setAttribute('aria-pressed',String(button===option));});
    option.setAttribute('aria-pressed',String(window.PPSTheme.mode===value));group.append(option);
  }
  row.append(label,group);return row;
}
function matureControl(){
  const row=el('div',undefined,{className:'consent-row'}),copy=el('strong','成人控制');
  const apply=async enabled=>{
    adultEnabled=enabled;write('adultEnabled',enabled);++sourceTurn;++sequence;covers.reset();if(!enabled)covers.clearPersisted();
    for(const entry of installed.filter(e=>e.meta.mature===true)){
      workers.get(entry.meta.id)?.stop();workers.delete(entry.meta.id);
      if(active?.entry===entry){active=null;localStorage.removeItem('hg.active');}
      // Activation is lazy: opening the switch never fetches a content page.
      entry.status=enabled?'ready':'disabled';delete entry.error;
    }
    write('plugins',installed);invalidateData();closeSheet();sourceOptions();await show('settings');
  };
  const toggle=button('',()=>{
    if(adultEnabled)return apply(false);
    showSheet('成人控制',[button('我已成年，同意开启',()=>apply(true),true),button('取消',()=>closeSheet())]);
  });toggle.className='consent-switch';toggle.setAttribute('role','switch');toggle.setAttribute('aria-checked',String(adultEnabled));toggle.setAttribute('aria-label','成人控制');row.append(copy,toggle);return row;
}
async function pluginPage(generation){
  const panel=el('div',undefined,{className:'panel'});panel.append(el('h2','导入内容源'),el('p','只导入你信任的 HPP JavaScript。此版运行格式兼容子集，Worker 不等同于 HGhub 的 Rust 安全沙箱。',{className:'muted'}));
  const trust=el('input',undefined,{type:'checkbox',id:'trust'}),trustLabel=el('label','我已审查或信任该插件代码');trustLabel.prepend(trust);panel.append(trustLabel);
  const trusted=()=>{if(!trust.checked)throw Error('请先确认信任插件代码');};
  const file=el('input',undefined,{type:'file',accept:'.js,text/javascript',ariaLabel:'选择 HPP 插件'});file.onchange=()=>run(async()=>{trusted();const f=file.files[0];if(f){closeSheet();await install(await f.text());}});panel.append(file);
  const url=el('input',undefined,{type:'url',placeholder:'插件或订阅链接',ariaLabel:'插件或订阅地址'}),row=el('div',undefined,{className:'row'});
  row.append(url,button('从网址导入',async()=>{trusted();closeSheet();await importURL(url.value);}));panel.append(row);
  const code=el('textarea',undefined,{placeholder:'粘贴单文件 HPP 插件代码',ariaLabel:'插件代码'});const installRow=el('div',undefined,{className:'row install-row'});
  installRow.append(button('安装粘贴代码',async()=>{trusted();closeSheet();await install(code.value);}),button('安装公开测试片源',async()=>{closeSheet();await install(await(await fetch('/demo.js?v='+BUILD)).text());},true));
  panel.append(code,installRow);
  const openImport=button('＋ 添加订阅 / 插件',()=>showSheet('添加内容源',[panel]),true);openImport.id='import-open';content.append(openImport);
  const subs=el('section',undefined,{className:'content-section'});
  const subsHead=el('div',undefined,{className:'section-head'});subsHead.append(el('h2','订阅'));subs.append(subsHead);
  const loading=el('p','正在读取代理软件中的订阅…',{className:'muted loading-line'});subs.append(loading);content.append(subs);
  try{
    const {subscriptions}=await api('subscriptions');
    if(generation!==sequence)return;
    loading.remove();
    if(subscriptions.length)subsHead.append(el('span',subscriptions.length+' 个',{className:'section-count'}));
    else subs.append(el('p','暂无订阅',{className:'muted empty-box'}));
    for(const sub of subscriptions){
      const row=button('',()=>showSheet(sub.name,[el('p',sub.url,{className:'muted'}),el('p','上次读取：'+new Date(sub.lastChecked).toLocaleString(),{className:'muted'}),button('查看 / 刷新订阅',()=>refreshSubscription(sub.url),true),button('移除订阅',async()=>{await api('subscriptions',{action:'remove',url:sub.url});return show('plugins');})]));
      row.className='subscription-button';row.setAttribute('aria-haspopup','dialog');
      const copy=el('span');copy.append(el('strong',sub.name),el('small','上次读取 '+new Date(sub.lastChecked).toLocaleDateString()));
      row.append(copy,el('span','›',{className:'chevron',ariaHidden:'true'}));subs.append(row);
    }
  }catch(e){if(generation!==sequence)return;loading.textContent='无法读取订阅：'+(e.message||String(e));}
  const installedHead=el('div',undefined,{className:'section-head'});installedHead.append(el('h2','已安装插件'));
  if(installed.length)installedHead.append(el('span',installed.length+' 个',{className:'section-count'}));
  content.append(installedHead);
  const grid=el('div',undefined,{className:'plugin-grid'});content.append(grid);
  if(!installed.length)grid.append(el('p','尚未安装插件',{className:'muted empty-box'}));
  for(const entry of installed){
    const item=button('',()=>pluginDetails(entry));item.className='plugin-button';item.setAttribute('aria-haspopup','dialog');
    const copy=el('span'),status=needsConsent(entry)?'已隐藏':entry.error?'待检查':entry.meta.kind==='resolver'?'解析器':'已安装';
    const statusLine=el('small',undefined,{className:'status-line'});
    const dot=el('span',undefined,{className:'status-dot'});dot.dataset.status=status;
    statusLine.append(dot,status);
    copy.append(el('strong',entry.meta.name),statusLine);
    item.append(copy,el('span','›',{className:'chevron',ariaHidden:'true'}));grid.append(item);
  }
}
function pluginDetails(entry){
    const box=el('div',undefined,{className:'plugin-details'});box.append(el('p',entry.meta.id+' · '+entry.meta.version,{className:'muted'}));
    let lines;
    if(entry.endpoints?.length){const label=el('label','站点线路');lines=el('select',undefined,{ariaLabel:entry.meta.name+'站点线路'});for(const line of entry.endpoints)lines.append(el('option',line.label||line.url,{value:line.id}));lines.value=entry.endpointId;label.append(lines);box.append(label);}
    if(!needsConsent(entry))box.append(button('重新启用',async()=>{if(entry.meta.kind==='resolver'){await load(entry);entry.status='ready';write('plugins',installed);tell('解析器已就绪');}else await choose(entry.meta.id);}));
    else box.append(button('前往设置',()=>show('settings')));
    if(entry.error)box.append(el('p','暂不兼容：'+entry.error));
    const fields=[];for(const s of entry.meta.settings||[]){const label=el('label',s.label||s.key);let input;
      if(s.type==='select'){input=el('select');for(const option of s.options||[])input.append(el('option',option.label,{value:option.value}));}
      else input=el('input',undefined,{type:s.type==='switch'?'checkbox':s.type==='number'?'number':s.type==='password'?'password':'text'});
      const value=entry.settings?.[s.key]??s.default;if(s.type==='switch')input.checked=!!value;else input.value=value??'';label.append(input);box.append(label);fields.push({s,input});}
    if(lines||fields.length)box.append(button('保存设置',async()=>{entry.settings=Object.fromEntries(fields.map(({s,input})=>[s.key,s.type==='switch'?input.checked:s.type==='number'?Number(input.value):input.value]));if(lines)entry.endpointId=lines.value;write('plugins',installed);if(active?.entry.meta.id===entry.meta.id&&!needsConsent(entry))active=await load(entry);invalidateData();closeSheet();notify('设置已保存');}));
    box.append(button('移除插件',async()=>{workers.get(entry.meta.id)?.stop();workers.delete(entry.meta.id);installed=installed.filter(x=>x!==entry);write('plugins',installed);invalidateData();localStorage.removeItem('hg.store.'+entry.meta.id);if(active?.entry.meta.id===entry.meta.id)active=null;sourceOptions();await show('plugins');}));showSheet(entry.meta.name,[box]);
}
$('#source-switch').onclick=openSources;
$('#refresh').onclick=()=>run(async()=>{
  if(view!=='home'||!active)return;
  const button=$('#refresh');button.classList.add('spinning');button.disabled=true;
  forceHomeRefresh=true;homeCache.delete(active.entry.meta.id);
  try{await show('home');notify('已刷新');}
  finally{forceHomeRefresh=false;button.classList.remove('spinning');button.disabled=false;}
});
window.addEventListener('popstate',event=>{
  const target=event.state?.view;
  if(sheet.open){closeSheet();history.pushState({view},'','#'+view);return;}
  run(async()=>{
    if(target==='subscription'){
      if(lastSubscription)previewSubscription(lastSubscription.manifest,lastSubscription.url,{push:false});
      else await show('plugins',{push:false,restore:true});
    }else if(target==='detail'||!target)await show('home',{push:false,restore:true});
    else await show(target,{push:false,restore:true});
  });
});
$('#sheet-close').onclick=closeSheet;
sheet.addEventListener('close',()=>{document.body.style.overflow='';sheet.style.transform='';});
sheet.addEventListener('click',e=>{const r=sheet.getBoundingClientRect();if(e.target===sheet&&(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom))closeSheet();});
const handle=sheet.querySelector('.sheet-handle');let dragY=null;
handle.addEventListener('pointerdown',e=>{dragY=e.clientY;handle.setPointerCapture(e.pointerId);});
handle.addEventListener('pointermove',e=>{if(dragY!==null)sheet.style.transform=`translateY(${Math.max(0,e.clientY-dragY)}px)`;});
handle.addEventListener('pointerup',e=>{if(dragY!==null&&e.clientY-dragY>80)closeSheet();dragY=null;sheet.style.transform='';});
handle.addEventListener('pointercancel',()=>{dragY=null;sheet.style.transform='';});
toast.querySelector('button').onclick=()=>{if(undoFavorite)undoFavorite();undoFavorite=null;toast.hidden=true;};
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>run(()=>show(b.dataset.view)));
$('.brand').onclick=e=>{e.preventDefault();run(()=>show('home'));};
$('#sources').onchange=()=>run(()=>choose($('#sources').value));
run(async()=>{
  const status=await api('status');
  if(status.build!==BUILD)throw Error('页面与代理脚本构建不一致，请更新模块及脚本后重新加载页面');
  $('#connection-label').textContent=status.app;
  $('#connection').classList.add('ready');
  $('#connection').title='构建 '+BUILD;
  $('#footer-credit').textContent='PPS @ '+new Date().getFullYear()+' '+status.app;
  sourceOptions();
  const usable=installed.filter(canBrowse);
  const untouched=sequence===0;
  if(untouched){
    view=usable.length?'home':'plugins';
    history.replaceState({view},'','#'+view);
  }
  if(usable.length){
    const selected=read('active',usable[0].meta.id);
    await choose(usable.some(p=>p.meta.id===selected)?selected:usable[0].meta.id,{navigate:untouched});
  }else if(untouched)await show('plugins',{push:false});
});
