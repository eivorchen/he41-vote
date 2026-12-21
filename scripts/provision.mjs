// This script runs only on the host's computer. No unencrypted roster is sent.
import {readFile} from 'node:fs/promises';
import {checkRoster,meetingId,request,seal,unseal,parseKey} from '../src/core.js';
import assert from 'node:assert/strict';
const read=async name=>JSON.parse(await readFile(name,'utf8'));
const {admin,live,demo}=await read(process.env.VOTE_CONFIG||'.private/credentials.json');
if(![admin,live,demo].every(k=>k&&parseKey(k)===k)||new Set([admin,live,demo]).size!==3) throw Error('请检查会议密钥');
const names=Array.from({length:34},(_,i)=>'同学'+String(i+1).padStart(2,'0'));
const sample={title:'演练场',review:names,party:names.slice(0,2)};
for(const [label,key,data] of [['demo',demo,sample],['live',live,process.env.SYNTHETIC==='1'?{...sample,title:'验收场'}:checkRoster(await read('.private/roster.json'))]]) {
  const id=await meetingId(key);
  const box=await seal(key,data);
  let now;
  try{now=await request({id,admin,action:'create',box,n:data.review.length});}
  catch(e){if(e.code!=='CONFLICT')throw e;now=await request({id,admin,action:'admin'});}
  const status=await request({action:'status',id});
  const recovered=await unseal(key,status.box);
  assert.deepEqual(recovered,data);
  assert.equal(now.n,data.review.length);
  assert.equal(now.box,status.box);
  if(process.env.SYNTHETIC==='1')console.log('test ID',id);
  console.log(label,'roster verified:',now.n,now.states,now.counts);
}
