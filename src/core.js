import { API_URL } from "./config.js";
// All meeting keys are random 256-bit secrets. The URL fragment never goes in an HTTP request.
const utf8 = new TextEncoder();
const hex = buf => Array.from(new Uint8Array(buf), n => n.toString(16).padStart(2,'0')).join('');
export const hash = async value => hex(await crypto.subtle.digest('SHA-256', utf8.encode(value)));
export const encode = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export const decode = text => Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
export function randomKey(){ return encode(crypto.getRandomValues(new Uint8Array(32))); }
export function parseKey(raw='') {
  const key = String(raw).trim().split('#').pop().replace(/^v=/,'');
  return /^[a-zA-Z0-9_-]{43}$/.test(key) && encode(decode(key))===key ? key : '';
}
export function checkRoster(data) {
  for(const [list,limit] of [[data.review,100],[data.party,2],[ [data.title],1]]) {
    if(!Array.isArray(list)||!list.length||list.length>limit||list.length!==new Set(list).size||
      list.some(v=>typeof v!=='string'||!v.trim()||v!==v.trim()||v.length>40||/[\n\r\t]/.test(v))) throw Error('名单格式有误或姓名重复');
  }
  if(data.party.length!==2 || !data.party.every(name=>data.review.includes(name))) throw Error('请核对两位推优人选与班级名单');
  return data;
}
export const meetingId = key => hash('ballot-id-v1:'+key);
const importKey = key => crypto.subtle.importKey('raw',decode(key),'AES-GCM',false,['encrypt','decrypt']);
export async function seal(key,data) {
  checkRoster(data);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({name:'AES-GCM',iv},await importKey(key),utf8.encode(JSON.stringify(data)));
  return encode(new Uint8Array([...iv,...new Uint8Array(cipher)]));
}
export async function unseal(key,box) {
  const raw=decode(box);
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12)},await importKey(key),raw.slice(12));
  return checkRoster(JSON.parse(new TextDecoder().decode(plain)));
}

const messages={
  NETWORK:'连接不稳定，请检查网络后重试。', NOT_FOUND:'未找到会议，请重新扫描现场二维码。',
  DUPLICATE:'本轮选票已收到，无需再次提交。', NOT_OPEN:'本轮暂未开放或已截止，请刷新查看。',
  FORBIDDEN:'主持人凭证无效，请使用原始主持台文件。', INVALID:'提交内容有误，请核对后重试。',
  INTERNAL:'服务暂时不可用，请稍后重试。', CONFLICT:'会议状态已变更，请刷新确认。',
  UNSUPPORTED:'请用新版浏览器打开完整的 HTTPS 链接。', BAD_KEY:'无法读取名单，请重新打开原始链接。'
};
export function problem(code) { return Object.assign(new Error(messages[code]||messages.INTERNAL),{code}); }
export async function request(args, url=API_URL) {
  const ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),15000);
  try {
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
      referrerPolicy:'no-referrer',credentials:'omit',signal:ctrl.signal,body:JSON.stringify(args)});
    const data=await response.json();
    if(!response.ok || data.error) throw problem(data.error||'INTERNAL');
    return data;
  } catch (e) { throw e.code && Object.prototype.hasOwnProperty.call(messages,e.code) ? e : problem('NETWORK'); }
  finally { clearTimeout(timer); }
}
export function ranked(names,totals) {
  const rows=names.map((name,i)=>({name,votes:totals[i],index:i})).sort((a,b)=>b.votes-a.votes||a.index-b.index);
  let rank=0;
  return rows.map((row,i)=>{if(!i||rows[i-1].votes!==row.votes)rank=i+1;return {...row,rank};});
}
export function summarize(data,round) {
  const votes=data.results[round],count=data.counts[round];
  if (data.states[round]!=='closed' || !Array.isArray(votes)) throw Error('本轮尚未结束');
  if (!Number.isInteger(count)||count<0||votes.length!==data[round].length||votes.some(n=>!Number.isInteger(n)||n<0||n>count)
     ||(round==='review' && votes.reduce((a,b)=>a+b,0)>4*count)) throw Error('统计校验失败，请核查数据');
  return round==='party' ? data.party.map((name,i)=>({name,yes:votes[i],no:count-votes[i]})) : ranked(data.review,votes);
}
export function csvReport(data,round) {
  const party=round==='party';
  const rows=summarize(data,round).map(x=>party?[x.name,x.yes,x.no,data.counts[round]]:[x.rank,x.name,x.votes,data.counts[round]]);
  const header=party?['姓名','赞成票','不赞成票','收回选票数']:['排名','姓名','得票数','收回选票数'];
  const safe=v=>'"'+String(v).replace(/^[=+\-@\t\r]/,"'$&").replace(/"/g,'""')+'"';
  return '\ufeff'+[header,...rows].map(r=>r.map(safe).join(',')).join('\r\n')+'\r\n';
}
