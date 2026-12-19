import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseManifest} from '../src/subscriptions.js';

test('subscribe manifest parses and matches plugin metadata',async()=>{
  const text=await readFile(new URL('../subscribe/manifest.json',import.meta.url),'utf8');
  const manifest=parseManifest(text,'https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/subscribe/manifest.json');
  assert.equal(manifest.plugins.length,6);
  assert.ok(!manifest.plugins.some(p=>['local.cxkjg','local.kxyy'].includes(p.id)),'dead plugins removed');
  for(const plugin of manifest.plugins){
    const file=plugin.url.split('/').pop();
    const mod=await import('../subscribe/'+file);
    assert.equal(mod.meta.id,plugin.id,file);
    assert.equal(mod.meta.version,plugin.version,file);
    assert.equal(typeof mod.default,'function',file);
  }
  const ppnix=await readFile(new URL('../subscribe/ppnix.js',import.meta.url),'utf8');
  assert.match(ppnix,/ppnix\.com\/cn\//,'PPnix defaults to the Chinese site');
});
