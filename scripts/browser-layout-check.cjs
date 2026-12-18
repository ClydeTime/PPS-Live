async(page)=>{
  if(!['localhost','127.0.0.1'].includes(new URL(page.url()).hostname))throw Error('Use an isolated acceptance server: this check resets browser storage');
  const base=new URL(page.url()).origin;
  const assert=(value,message)=>{if(!value)throw Error(message);};
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const fixture=(id,name,mature=false)=>({
    meta:{id,name,version:'1.0.0',mature},status:mature?'disabled':'ready',
    code:`export const meta=${JSON.stringify({id,name,version:'1.0.0',protocol:1,mature,settings:[{key:'label',label:'自定义名称',type:'text',default:'默认'}]})};
      export default ()=>({
        home:{getSections:()=>({items:[
          {title:'正在热播',items:Array.from({length:8},(_,i)=>({id:'film-'+i,title:'影片 '+(i+1),badge:'更新至12集'}))},
          {title:'电影',items:[{id:'movie',title:'电影选集'}]},
          {title:'剧集',items:[{id:'series',title:'剧集选集'}]}
        ]})},
        search:{search:({query})=>({items:[{id:'search',title:query+' 搜索结果'}]})},
        media:{getDetail:({id})=>({id,title:'影片详情',playlists:[]}),resolvePlayback:()=>({streams:[]})}
      });`
  });
  const entries=[
    fixture('fixture.one','片库一'),fixture('fixture.two','片库二'),
    fixture('fixture.three','纪录片'),fixture('fixture.four','公开测试片源'),
    fixture('fixture.mature.one','分级测试一',true),fixture('fixture.mature.two','分级测试二',true),
    fixture('fixture.long','用于检查长名称换行的内容源'),fixture('fixture.last','电影合集')
  ];
  await page.goto(base);
  await page.waitForFunction(()=>document.querySelector('#source-label').textContent!=='选择内容源'||document.querySelector('#page-title').textContent==='插件');
  await page.evaluate(entries=>{localStorage.clear();localStorage.setItem('hg.plugins',JSON.stringify(entries));},entries);
  let heldWorker,workerSeen;
  const requested=new Promise(resolve=>{workerSeen=resolve;});
  await page.route('**/worker.js*',route=>{heldWorker=route;workerSeen();});
  await page.reload({waitUntil:'domcontentloaded'});
  await requested;
  await page.locator('nav [data-view=settings]').click();
  await heldWorker.continue();
  await page.unroute('**/worker.js*');
  await page.waitForFunction(()=>document.querySelector('#source-label').textContent==='片库一');
  assert(await page.locator('#page-title').innerText()==='我的','Source initialization stole navigation');
  await page.locator('nav [data-view=home]').click();
  await page.locator('.feature').waitFor();
  await page.setViewportSize({width:390,height:844});
  assert(await page.locator('#page-title').innerText()==='首页','Home title');
  assert(await page.locator('#quick-search').count()===0,'Duplicate search shortcut');
  assert(await page.locator('nav button').count()===4,'Four navigation destinations');
  assert(await page.getByRole('button',{name:'打开详情：影片 1',exact:true}).count()===1,'Duplicate feature');
  const dimensions=[];
  for(const width of [320,390,768,820,1024,1440]){
    await page.setViewportSize({width,height:900});
    const measure=await page.evaluate(()=>{
      const grid=document.querySelector('.media-list'),cards=[...grid.children].filter(e=>e.offsetWidth).slice(0,2).map(e=>e.getBoundingClientRect());
      return {width:innerWidth,scroll:document.documentElement.scrollWidth,columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,sameRow:cards[0].y===cards[1].y,sameWidth:Math.abs(cards[0].width-cards[1].width)<1};
    });
    assert(measure.width===measure.scroll,'Overflow at '+width);
    assert(measure.sameRow&&measure.sameWidth,'Uneven video grid at '+width);
    assert(measure.columns===(width<680?2:width<1024?3:4),'Grid column count');
    dimensions.push(measure);
  }
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'电影',exact:true}).click();
  assert(!await page.locator('.home-banner').isVisible(),'Category banner should hide');
  assert(await page.locator('.content-section:visible').count()===1,'Category isolation');
  await page.getByRole('button',{name:'推荐',exact:true}).click();
  assert(await page.locator('.home-banner').isVisible(),'Recommended banner');
  await page.getByRole('button',{name:'收藏影片 1',exact:true}).first().click();
  for(const [view,title] of [['search','搜索'],['plugins','插件'],['settings','我的']]){
    await page.locator('nav [data-view="'+view+'"]').click();
    assert(await page.locator('#page-title').innerText()===title,'Destination title');
    assert(!await page.locator('#source-switch').isVisible(),'Source shown outside home: '+view);
    if(view==='search'){
      await page.getByRole('searchbox').fill('关键字');
      await page.locator('.search-form button[type=submit]').click();
      const matches=page.getByRole('button',{name:'打开详情：关键字 搜索结果'});
      for(let i=0;i<6&&await matches.count()<6;i++){
        await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
        await page.waitForFunction(()=>!document.querySelector('#message').textContent);
        await page.waitForTimeout(100);
      }
      await matches.nth(5).waitFor();
      await page.getByRole('button',{name:'当前插件',exact:true}).click();
      await page.locator('.search-form button[type=submit]').click();
      await matches.first().waitFor();
      assert(await matches.count()===1,'Current source search');
      await page.getByRole('button',{name:'多选来源',exact:true}).click();
      await page.getByLabel('片库一',{exact:true}).check();
      await page.getByLabel('片库二',{exact:true}).check();
      await page.getByRole('button',{name:'确定',exact:true}).click();
      await page.locator('.search-form button[type=submit]').click();
      if(await matches.count()<2)await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
      await matches.nth(1).waitFor();
      assert(await matches.count()===2,'Multi-source search');
    }
    if(view==='settings'){
      assert(await page.locator('#my-favorites .media-card').count()===1,'Favorite missing');
      await page.getByRole('heading',{name:'观看历史'}).waitFor();
      assert(await page.locator('#content > :last-child').getAttribute('class')==='consent-row','Adult control is not last');
      await page.getByRole('button',{name:'取消收藏影片 1',exact:true}).click();
      await page.getByText('暂无收藏',{exact:true}).waitFor();
      await page.locator('#toast button').click();
      await page.locator('#my-favorites .media-card').waitFor();
      assert(await page.locator('.brand img').evaluate(img=>img.complete&&img.naturalWidth>0),'Icon failed to load');
    }
    if(view==='plugins'){
      await page.locator('.plugin-button').first().waitFor();
      assert(await page.getByRole('switch').count()===0,'Consent still in plugins');
      assert(await page.locator('.plugin-button').count()===8,'Compact plugin count');
      for(const size of await page.locator('.plugin-button').evaluateAll(nodes=>nodes.map(n=>({w:n.offsetWidth,h:n.offsetHeight})))){
        assert(size.h>=44&&size.h<=90&&size.w>100,'Plugin button too large or too small');
      }
      await page.screenshot({path:'output/playwright/plugins-redesign-390.png'});
      await page.getByRole('button',{name:/片库一 已安装/}).click();
      await page.getByLabel('自定义名称').fill('新名称');
      await page.getByRole('button',{name:'保存设置',exact:true}).click();
      assert(await page.evaluate(()=>JSON.parse(localStorage.getItem('hg.plugins'))[0].settings.label)==='新名称','Plugin settings save');
    }
  }
  const toggle=page.getByRole('switch',{name:'成人控制',exact:true});
  assert(await toggle.count()===1&&await toggle.getAttribute('aria-checked')==='false','One global switch, default off');
  assert((await page.locator('.consent-row').innerText()).trim()==='成人控制','Extra consent explanation');
  await toggle.click();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  assert(await toggle.getAttribute('aria-checked')==='false','Cancel changed consent');
  await toggle.click();
  await page.getByRole('button',{name:'我已成年，同意开启'}).click();
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('hg.plugins')).filter(e=>e.meta.mature).every(e=>e.status==='ready'));
  await page.screenshot({path:'output/playwright/settings-redesign-390.png'});
  await page.reload();
  await page.locator('.feature').waitFor();
  await page.locator('nav [data-view=settings]').click();
  assert(await toggle.getAttribute('aria-checked')==='true','Consent persistence');
  await toggle.click();
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('hg.plugins')).filter(e=>e.meta.mature).every(e=>e.status==='disabled'));
  await page.locator('nav [data-view=home]').click();
  await page.locator('#source-switch').click();
  assert(await page.locator('.source-line').count()===6,'Mature sources visible after disabling');
  await page.getByRole('button',{name:'关闭面板'}).click();

  const manifestURL='https://example.com/ui-check/manifest.json';
  const manifest={name:'布局验收订阅',description:'中性插件用于界面测试',plugins:entries.map(e=>({...e.meta,url:e.meta.id+'.js'}))};
  let failImport=false;
  await page.route('**/api/fetch',async route=>{
    const data=route.request().postDataJSON();
    if(data.url===manifestURL)return route.fulfill({json:{status:200,headers:{},data:JSON.stringify(manifest)}});
    const plugin=entries.find(e=>data.url==='https://example.com/ui-check/'+e.meta.id+'.js');
    if(plugin)return route.fulfill({json:{status:failImport?503:200,headers:{},data:failImport?'Unavailable':plugin.code}});
    return route.continue();
  });
  await page.locator('nav [data-view=plugins]').click();
  await page.locator('#import-open').click();
  await page.getByRole('checkbox',{name:'我已审查或信任该插件代码'}).check();
  await page.getByLabel('插件或订阅地址').fill(manifestURL);
  await page.getByRole('button',{name:'从网址导入'}).click();
  await page.locator('.plugin-pick').first().waitFor();
  assert(await page.locator('.plugin-pick').count()===8,'Compact manifest selection count');
  assert(!await page.locator('#source-switch').isVisible(),'Source shown in subscription');
  await page.locator('.plugin-pick input').first().check();
  await page.getByRole('checkbox',{name:'我信任并安装所选插件'}).check();
  await page.getByRole('button',{name:'导入所选插件'}).click();
  await page.getByText('片库一：已成功',{exact:true}).waitFor();
  assert(!await page.getByText(/初始化通过|未验证内容接口/).count(),'Verbose import feedback');
  await page.screenshot({path:'output/playwright/subscription-redesign-390.png'});
  failImport=true;
  await page.locator('.plugin-pick input').first().check();
  await page.getByRole('button',{name:'导入所选插件'}).click();
  await page.getByText('片库一：失败：下载失败 HTTP 503',{exact:true}).waitFor();
  failImport=false;
  await page.getByRole('button',{name:'← 返回插件',exact:true}).click();
  await page.getByRole('button',{name:'布局验收订阅',exact:false}).click();
  await page.getByRole('button',{name:'查看 / 刷新订阅'}).click();
  await page.locator('.plugin-pick').first().waitFor();
  await page.getByRole('button',{name:'← 返回插件',exact:true}).click();
  await page.getByRole('button',{name:'布局验收订阅',exact:false}).click();
  await page.getByRole('button',{name:'移除订阅'}).click();
  await page.waitForFunction(()=>!document.querySelector('#sheet').open&&document.querySelectorAll('.plugin-button').length===8&&document.querySelectorAll('.subscription-button').length===0);
  assert(await page.locator('.subscription-button').count()===0,'Subscription removal');
  await page.getByRole('button',{name:/电影合集 已安装/}).click();
  await page.getByRole('button',{name:'移除插件'}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.plugin-button').length===7);
  await page.setViewportSize({width:320,height:844});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth),'320px plugin overflow');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('nav [data-view=settings]').click();
  assert(await toggle.isVisible(),'Reduced motion hides control');
  assert(errors.length===0,errors.join('\n'));
  await page.unroute('**/api/fetch');
  return {dimensions,compactPlugins:true,subscriptionImportRefreshRemove:true,settings:true,globalConsent:true,searchAndFavorites:true,pageErrors:errors};
}
