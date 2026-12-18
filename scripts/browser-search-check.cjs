async(page)=>{
  if(!['localhost','127.0.0.1'].includes(new URL(page.url()).hostname))throw Error('Isolated preview only');
  const assert=(ok,text)=>{if(!ok)throw Error(text);};
  const make=id=>({
    meta:{id,name:id,version:'1.0.0'},status:'ready',
    code:`export const meta={id:'${id}',name:'${id}',version:'1.0.0',protocol:1};
      export default hg=>({
        home:{getSections:()=>({items:[]})},
        media:{getDetail:()=>({title:'测试',playlists:[]}),resolvePlayback:()=>({streams:[]})},
        search:{search:async({query,cursor,limit})=>{
          await hg.storage.set('calls',[...(await hg.storage.get('calls')||[]),query+':'+(cursor||'first')]);
          if(query==='cap'){
            await hg.storage.set('limits',[...(await hg.storage.get('limits')||[]),limit]);
            const offset=Number(cursor||0);
            return {items:Array.from({length:12},(_,i)=>({id:String(offset+i),title:'结果 '+(offset+i)})),next:String(offset+12)};
          }
          if(query==='delay')await new Promise(resolve=>setTimeout(resolve,500));
          if(cursor)await new Promise(resolve=>setTimeout(resolve,200));
          return cursor?{items:[{id:'6',title:'重复条目'},{id:'7',title:query+' 后续'},{id:'8',title:'其他续集'}]}:
          {items:Array.from({length:7},(_,i)=>({id:String(i),title:i===5?query:i===3?query+' 续集':'其他影片 '+i})),next:'second'};
        }}
      });`
  });
  await page.evaluate(entries=>{localStorage.clear();localStorage.setItem('hg.plugins',JSON.stringify(entries));},[make('first'),make('second')]);
  await page.reload();await page.waitForFunction(()=>localStorage.getItem('hg.active'),null,{timeout:5000}).catch(async()=>{throw Error('Source init: '+await page.locator('#message').innerText());});
  await page.setViewportSize({width:390,height:700});
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  const submit=async q=>{await page.getByRole('searchbox').fill(q);await page.locator('.search-form button').click();};
  const calls=()=>page.evaluate(()=>['first','second'].map(id=>JSON.parse(localStorage.getItem('hg.store.'+id)||'{}').calls?.value||[]));
  await submit('三体');await page.locator('.media-card').nth(6).waitFor();
  await page.waitForTimeout(200);
  assert(JSON.stringify(await calls())===JSON.stringify([['三体:first'],[]]),'Offscreen source/page requested');
  assert(await page.locator('.media-card .card-copy strong').first().innerText()==='三体','Exact title not ranked first');
  const original=await page.locator('.media-card').evaluateAll(cards=>cards.map(c=>c.dataset.title));
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  const anchor=await page.locator('.media-card').nth(5).evaluate(card=>({top:card.getBoundingClientRect().top,y:scrollY}));
  await page.locator('.media-card').nth(8).waitFor();
  const after=await page.locator('.media-card').nth(5).evaluate(card=>({top:card.getBoundingClientRect().top,y:scrollY}));
  assert(Math.abs(anchor.y-after.y)<2&&Math.abs(anchor.top-after.top)<2,'Pagination moved the reading position: '+JSON.stringify({anchor,after}));
  assert(JSON.stringify((await page.locator('.media-card').evaluateAll(cards=>cards.map(c=>c.dataset.title))).slice(0,7))===JSON.stringify(original),'Pagination reordered visible results');
  assert(await page.locator('.media-list').count()===1,'Pagination created another grid');
  assert(await page.locator('.media-card').count()===9,'Deduplication failed');
  const packed=await page.locator('.media-list').evaluate(grid=>{
    const boxes=[...grid.children].map(n=>n.getBoundingClientRect());
    return boxes.every((b,i)=>i%2===0||Math.abs(b.top-boxes[i-1].top)<1);
  });
  assert(packed,'Pagination left an interior empty slot');
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  await page.locator('section h2').filter({hasText:'second'}).waitFor();
  assert(JSON.stringify(await calls())===JSON.stringify([['三体:first','三体:second'],['三体:first']]),'Plugin order not preserved');
  for(const name of ['first','second']){
    const section=page.locator('#content section').filter({has:page.getByRole('heading',{name,exact:true})});
    assert(await section.getByRole('heading',{name,exact:true}).count()===1,'Missing source heading');
    assert(await section.locator('.card-source').count()===0,'Repeated source labels');
  }
  await page.screenshot({path:'output/playwright/search-050.png'});
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  const finalY=await page.evaluate(()=>scrollY);
  await page.getByRole('button',{name:'已显示全部结果',exact:true}).waitFor();
  assert(await page.getByRole('button',{name:'已显示全部结果',exact:true}).isDisabled(),'Completed search remains actionable');
  assert(Math.abs(finalY-await page.evaluate(()=>scrollY))<2,'Completing search shifted scroll position');
  await page.evaluate(()=>scrollTo(0,0));
  await submit('delay');
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('hg.store.first')).calls.value.includes('delay:first'),null,{timeout:5000}).catch(async()=>{throw Error('Delayed request: '+await page.locator('#content').innerText());});
  await page.getByRole('button',{name:'我的',exact:true}).click();
  await page.waitForTimeout(650);
  assert(await page.locator('#page-title').innerText()==='我的','Late search overwrote navigation');
  assert(!(await calls())[1].includes('delay:first'),'Cancelled search fetched next source');
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  await submit('cap');
  await page.locator('.media-card').nth(11).waitFor();
  for(let step=0;step<8&&!await page.getByRole('button',{name:'已显示全部结果',exact:true}).count();step++){
    await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
    await page.waitForTimeout(160);
  }
  await page.getByRole('button',{name:'已显示全部结果',exact:true}).waitFor();
  assert(await page.locator('.media-card').count()===40,'Multiple sources must return at most 20 cards each');
  for(const name of ['first','second']){
    assert(await page.locator('#content section').filter({has:page.getByRole('heading',{name,exact:true})}).locator('.media-card').count()===20,'Source cap: '+name);
  }
  const limits=await page.evaluate(()=>['first','second'].map(id=>JSON.parse(localStorage.getItem('hg.store.'+id)).limits.value));
  assert(JSON.stringify(limits)===JSON.stringify([[12,8],[12,8]]),'Extra requests after cap: '+JSON.stringify(limits));
  await page.locator('form summary').click();
  await page.getByRole('checkbox',{name:'当前插件',exact:true}).check();
  await submit('cap');
  await page.locator('.media-card').nth(11).waitFor();
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  await page.locator('.media-card').nth(23).waitFor();
  await page.getByRole('button',{name:'我的',exact:true}).click();
  return {lazy:true,sequential:true,ranking:true,scrollStable:true,sourceHeadings:true,multiSourceCap:20,singleSourcePagination:true,singleGrid:true,deduplication:true,cancelled:true};
}
