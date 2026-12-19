import test from 'node:test';
import assert from 'node:assert/strict';
import {srtToVtt,isVtt,defaultSubtitleIndex} from '../src/subtitles.js';

test('srt converts to webvtt',()=>{
  const vtt=srtToVtt('1\r\n00:01:18,579 --> 00:01:21,206\r\n嗨 我叫彼得·帕克\r\n');
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.match(vtt,/00:01:18\.579 --> 00:01:21\.206/);
  assert.match(vtt,/彼得·帕克/);
  assert.equal(isVtt(vtt),true);
  assert.equal(isVtt('1\n00:00:01,000 --> 00:00:02,000\nx'),false);
});
test('default subtitle prefers simplified chinese',()=>{
  const subs=[{language:'en'},{language:'zh-Hant'},{language:'zh-Hans'}];
  assert.equal(defaultSubtitleIndex(subs),2);
  assert.equal(defaultSubtitleIndex([{language:'en'}]),0);
  assert.equal(defaultSubtitleIndex([]),-1);
});
