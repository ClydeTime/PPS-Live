async(page)=>{
  if(!['localhost','127.0.0.1'].includes(new URL(page.url()).hostname))throw Error('Isolated preview only');
  const assert=(ok,text)=>{if(!ok)throw Error(text);};
  const theme=()=>page.locator('html').getAttribute('data-theme');
  await page.emulateMedia({colorScheme:'light'});
  await page.evaluate(()=>localStorage.removeItem('hg.theme'));
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#connection').textContent==='Surge');
  assert(await theme()==='light','Default must follow system light theme');
  assert(await page.locator('#footer-credit').innerText()==='PPS @ '+new Date().getFullYear()+' Surge','Footer identity');
  assert(await page.locator('footer > #footer-credit').count()===1,'Footer left identity missing');
  await page.getByRole('button',{name:'我的',exact:true}).click();
  assert(!await page.locator('#plugin-note').isVisible(),'Content note outside plugin page');
  assert(await page.getByRole('button',{name:'自动',exact:true}).getAttribute('aria-pressed')==='true','Default mode');
  assert(await page.locator('.theme-row').evaluate(row=>!!(row.compareDocumentPosition(document.querySelector('.consent-row'))&Node.DOCUMENT_POSITION_FOLLOWING)),'Theme must precede adult control');
  const lightFilter=await page.locator('.brand img').evaluate(img=>getComputedStyle(img).filter);
  assert(lightFilter==='none','Day icon must retain original colors');
  await page.getByRole('button',{name:'夜间',exact:true}).click();
  assert(await theme()==='dark','Manual dark theme');
  assert(await page.locator('.brand img').evaluate(img=>getComputedStyle(img).filter)===lightFilter,'Icon colors must stay original in both themes');
  await page.reload();
  assert(await theme()==='dark','Theme does not survive reload');
  await page.getByRole('button',{name:'我的',exact:true}).click();
  await page.getByRole('button',{name:'自动',exact:true}).click();
  assert(await theme()==='light','Auto did not restore system preference');
  await page.emulateMedia({colorScheme:'dark'});
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:'output/playwright/theme-dark-061.png'});
  await page.getByRole('button',{name:'日间',exact:true}).click();
  assert(await theme()==='light','Manual light ignores dark system');
  await page.screenshot({path:'output/playwright/theme-light-061.png'});
  for(const width of [320,390,844]){
    await page.setViewportSize({width,height:600});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth),'Theme controls overflow '+width);
  }
  await page.getByRole('button',{name:'插件',exact:true}).click();
  assert(await page.locator('footer > #plugin-note').isVisible(),'Plugin footer note missing');
  assert(await page.locator('#plugin-note').evaluate(note=>note.getBoundingClientRect().left>document.querySelector('#footer-credit').getBoundingClientRect().right),'Plugin note must be on the right');
  await page.getByRole('button',{name:'首页',exact:true}).click();
  assert(!await page.locator('#plugin-note').isVisible(),'Home must not show plugin note');
  assert(!await page.locator('#connection').innerText().then(text=>text.includes('已连接')),'Connection label not simplified');
  await page.getByRole('button',{name:'我的',exact:true}).click();
  await page.getByRole('button',{name:'自动',exact:true}).click();
  return {defaultAuto:true,manualModes:true,systemChanges:true,persisted:true,originalIconColors:true,footer:true,pluginNote:true};
}
