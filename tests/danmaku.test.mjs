import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDanmaku} from '../src/danmaku.js';

test('danmaku parses, sorts and cleans',()=>{
  const items=parseDanmaku(JSON.stringify([
    {text:'b',time:5},{text:'a',time:1},{text:'',time:2},
    {text:'MJ&#92;',time:3},{text:'x',time:'bad'},null]));
  assert.deepEqual(items.map(i=>i.text),['a','MJ\\','b']);
  assert.deepEqual(parseDanmaku('not json'),[]);
  assert.deepEqual(parseDanmaku('{}'),[]);
});
