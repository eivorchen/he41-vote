import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkRoster,parseKey,randomKey,seal,unseal,meetingId,ranked,summarize,csvReport} from '../src/core.js';
import {ballotUrl} from '../src/config.js';
const roster={title:'测试',party:['甲','乙'],review:['甲','乙','丙']};
test('会议链接中的密钥只放在片段内，口令和网址均可解析',async()=>{
  const key=randomKey();
  assert.equal(parseKey(ballotUrl(key)),key);
  assert.equal(parseKey(key),key);
  assert.equal(parseKey(key+'x'),'');
  assert.equal(parseKey('invalid'),'');
  assert.equal(parseKey('https://example.org/'),'');
  assert.equal(new URL(ballotUrl(key)).search,'');
  assert.match(await meetingId(key),/^[0-9a-f]{64}$/);
  assert.notEqual(await meetingId(randomKey()),await meetingId(key));
});
test('名单加密可还原，用错密钥或密文损坏会报错',async()=>{
  const key=randomKey(),box=await seal(key,roster);
  assert.notEqual(await seal(key,roster),box);
  assert.deepEqual(await unseal(key,box),roster);
  await assert.rejects(unseal(randomKey(),box));
  await assert.rejects(unseal(key,box.slice(0,12)+(box[12]==='a'?'b':'a')+box.slice(13)));
});
test('拒绝重名、空名、缺失或不在名单的推优人选',()=>{
  for(const review of [['甲','甲','乙'],['甲','乙',' '],['甲'],[]])
    assert.throws(()=>checkRoster({...roster,review}));
  assert.throws(()=>checkRoster({...roster,party:['甲','甲']}));
});
const data={...roster,states:{party:'closed',review:'closed'},counts:{party:3,review:4},results:{party:[0,3],review:[1,3,3]}};
test('得票降序且并列时保持名单顺序，下一名跳过并列人数',()=>{
  assert.deepEqual(ranked(roster.review,[1,3,3]).map(x=>[x.rank,x.name]),[[1,'乙'],[1,'丙'],[3,'甲']]);
  assert.deepEqual(ranked(roster.review,[0,0,0]).map(x=>x.rank),[1,1,1]);
  assert.deepEqual(summarize(data,'party'),[{name:'甲',yes:0,no:3},{name:'乙',yes:3,no:0}]);
  assert.throws(()=>summarize({...data,states:{review:'open'}},'review'));
  assert.throws(()=>summarize({...data,results:{party:[4,0]}},'party'));
});
test('CSV 防护公式并保持中文与并列名次',()=>{
  const csv=csvReport({...data,review:['=1+1','乙','丙']},'review');
  assert(csv.startsWith('\uFEFF'));
  assert(csv.includes('"1","乙","3","4"'));
  assert(csv.includes('"3","\'=1+1"'));
  assert.equal(csv.trim().split('\r\n').length,4);
});
