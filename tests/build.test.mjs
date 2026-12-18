import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';

const dist=new URL('../dist/',import.meta.url);
const entries={
  'HGhub.sgmodule':'hghub.min.js',
  'HGhub.plugin':'hghub.min.js',
  'HGhub.snippet':'hghub.min.js',
  'HGhub.stoverride':'hghub.min.js',
  'HGhub.egern.yaml':'hghub.min.js',
  'HGhub.shadowrocket.sgmodule':'hghub.min.js'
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
    assert.ok(config.includes(script),file);
    assert.match(config,new RegExp(script.replace(/\./g,'\\.')+'\\?build=[a-f0-9]{12}'),file);
    assert.doesNotMatch(config,/\[Host\]|^\s*hosts:|\baddress=|198\.18\.0\.19/m,file);
    assert.ok((await readFile(new URL(script,dist))).length>0);
    assert.doesNotMatch(config,/\bhghub(?:-[\w]+)?\.js\b/,file);
  }
});

test('every distributed JavaScript has a smaller minified pair and size metadata matches',async()=>{
  const files=await readdir(dist),info=JSON.parse(await readFile(new URL('build-info.json',dist),'utf8'));
  assert.deepEqual(files.filter(f=>f.endsWith('.js')).sort(),['hghub.js','hghub.min.js']);
  for(const file of files.filter(f=>f.endsWith('.js')&&!f.endsWith('.min.js'))){
    const minFile=file.replace(/\.js$/,'.min.js');
    const source=await readFile(new URL(file,dist)),compact=await readFile(new URL(minFile,dist));
    assert.ok(compact.length<source.length,file);
    // Cap raised from 600 KB when hls.js (light) was bundled for MSE
    // playback; Safari native HLS cannot play octet-stream segments.
    assert.ok(compact.length<520000,file+' must stay small enough for proxy script engines: '+compact.length);
    if(file!=='demo.js'){
      assert.ok(source.toString().split('\n').length>500,'source should be readable');
      assert.deepEqual(info.artifacts[file],{sourceBytes:source.length,minFile,minBytes:compact.length});
      assert.match(compact.toString(),/https:\/\/github\.com\/Minireel\/HGhub/);
    }
  }
});
