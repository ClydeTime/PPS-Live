import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';

const dist=new URL('../dist/',import.meta.url);
const entries={
  'PPS.sgmodule':'pps.min.js',
  'PPS.plugin':'pps.min.js',
  'PPS.snippet':'pps.min.js',
  'PPS.stoverride':'pps.min.js',
  'PPS.egern.yaml':'pps.min.js',
  'PPS.shadowrocket.sgmodule':'pps.min.js'
};

test('install metadata includes public artwork and supported category fields',async()=>{
  for(const file of Object.keys(entries)){
    const config=await readFile(new URL(file,dist),'utf8');
    assert.match(config,/https:\/\/raw\.githubusercontent\.com\/ClydeTime\/PPS-Live\/main\/src\/icon\.png/,file);
    assert.match(config,/@ClydeTime/,file);
    assert.doesNotMatch(config,/HPP 点播/,file);
    if(file.endsWith('.sgmodule'))assert.match(config,/^#!category=MK$/m,file);
    if(file.endsWith('.plugin'))assert.match(config,/^#!tag=MK$/m,file);
    if(file.endsWith('.stoverride'))assert.match(config,/^category: MK$/m,file);
  }
});

test('all six install files reference existing minified scripts and no fixed IP mapping',async()=>{
  for(const [file,script] of Object.entries(entries)){
    const config=await readFile(new URL(file,dist),'utf8');
    assert.ok(config.includes(script),file);assert.ok(config.includes('pps-media.min.js'),file+' must route media to the light script');
    assert.doesNotMatch(config,/\?build=/,file+' must reference the latest script without a build id');
    assert.doesNotMatch(config,/\[Host\]|^\s*hosts:|\baddress=|198\.18\.0\.19/m,file);
    assert.ok((await readFile(new URL(script,dist))).length>0);
    assert.doesNotMatch(config,/\bhghub(?:-[\w]+)?\.js\b/,file);
  }
});

test('every distributed JavaScript has a smaller minified pair and size metadata matches',async()=>{
  const files=await readdir(dist),info=JSON.parse(await readFile(new URL('build-info.json',dist),'utf8'));
  assert.deepEqual(files.filter(f=>f.endsWith('.js')).sort(),['pps-media.js','pps-media.min.js','pps.js','pps.min.js']);
  for(const file of files.filter(f=>f.endsWith('.js')&&!f.endsWith('.min.js'))){
    const minFile=file.replace(/\.js$/,'.min.js');
    const source=await readFile(new URL(file,dist)),compact=await readFile(new URL(minFile,dist));
    assert.ok(compact.length<source.length,file);
    // Cap raised from 600 KB when hls.js (light) was bundled for MSE
    // playback; Safari native HLS cannot play octet-stream segments.
    assert.ok(compact.length<(file==='pps-media.js'?20000:330000),file+' must stay small enough for proxy script engines: '+compact.length);
    if(file!=='demo.js'){
      assert.ok(source.toString().split('\n').length>(file==='pps-media.js'?200:500),'source should be readable');
      assert.deepEqual(info.artifacts[file],{sourceBytes:source.length,minFile,minBytes:compact.length});
      assert.match(compact.toString(),/evolved from Minireel\/HGhub/);
    }
  }
});

test('main and media patterns are mutually exclusive',async()=>{
  const config=await readFile(new URL('PPS.sgmodule',dist),'utf8');
  const patterns=[...config.matchAll(/pattern=([^,]+),/g)].map(m=>new RegExp(m[1]));
  assert.equal(patterns.length,2);
  const [main,media]=patterns;
  for(const url of ['https://pps.com/','https://pps.com/app.js?v=x','https://pps.com/api/fetch','https://pps.com:443/api/status']){
    assert.ok(main.test(url),url+' -> main');assert.ok(!media.test(url),url+' not media');
  }
  for(const url of ['https://pps.com/media/abc/root','https://pps.com:443/media/abc/segment?url=x']){
    assert.ok(media.test(url),url+' -> media');assert.ok(!main.test(url),url+' not main');
  }
});
