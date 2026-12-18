import test from 'node:test';
import assert from 'node:assert/strict';
import {getDomain} from '../src/shims/tldts.js';
import {CookieJar} from 'tough-cookie';

test('tldts shim resolves registrable domains and rejects public suffixes',()=>{
  assert.equal(getDomain('www.example.com'),'example.com');
  assert.equal(getDomain('a.b.example.com.cn'),'example.com.cn');
  assert.equal(getDomain('example.com.cn'),'example.com.cn');
  assert.equal(getDomain('com.cn'),null);
  assert.equal(getDomain('localhost'),null);
  assert.equal(getDomain('192.168.1.1'),'192.168.1.1');
  const jar=new CookieJar(undefined,{rejectPublicSuffixes:true});
  assert.throws(()=>jar.setCookieSync('a=1; Domain=com.cn','https://www.example.com.cn/'));
  jar.setCookieSync('a=1; Domain=example.com.cn','https://www.example.com.cn/');
  assert.match(jar.getCookieStringSync('https://api.example.com.cn/'),/a=1/);
});
