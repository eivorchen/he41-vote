import {meetingId, parseKey, randomKey, hash, unseal, request, problem} from './core.js';
export const readKey = () => parseKey(location.hash);
export function openLink(value) {
  const key = parseKey(value);
  if (!key) return false;
  location.replace(location.pathname+'#v='+key);
  location.reload();
  return true;
}
window.addEventListener('hashchange',()=>location.reload());

let pending, roster, lastBox, temporary = false;
const key=readKey();
function browserToken(storageKey) {
  for (const kind of ['localStorage','sessionStorage']) {
    try {
      const storage=window[kind];
      const current=parseKey(storage.getItem(storageKey)||'');
      if(current) { if(kind==='sessionStorage') temporary=true; return current; }
      storage.setItem(storageKey,randomKey());
      const saved=parseKey(storage.getItem(storageKey)||'');
      if(saved) { if(kind==='sessionStorage') temporary=true; return saved; }
    } catch { /* Private tabs may deny persistent storage. */ }
  }
  temporary=true;
  return randomKey();
}
function hints() {
  // A collision only triggers a warning. No raw device characteristics are sent.
  try {
    const size=[screen.width,screen.height].sort((a,b)=>a-b);
    return JSON.stringify([size,devicePixelRatio,screen.colorDepth,navigator.language,navigator.hardwareConcurrency,
      navigator.maxTouchPoints,navigator.userAgent,Intl.DateTimeFormat().resolvedOptions().timeZone]);
  } catch { return ''; }
}
async function identity() {
  if(!key) throw problem('NOT_FOUND');
  if(!globalThis.crypto?.subtle) throw problem('UNSUPPORTED');
  const id=await meetingId(key),device={},fp={},traits=hints();
  for(const round of ['party','review']) {
    const storageKey='vote.v1.'+id+'.'+round;
    const token=navigator.locks?.request ? await navigator.locks.request(storageKey,()=>browserToken(storageKey)).catch(()=>browserToken(storageKey)) : browserToken(storageKey);
    device[round]=await hash('device:'+key+':'+round+':'+token);
    fp[round]=traits?await hash('hint:'+key+':'+round+':'+traits):'';
  }
  return {id,device,fp};
}
const credentials=()=>pending||(pending=identity());
export async function getStatus(){
  const auth=await credentials();
  const data=await request({action:'status',...auth});
  if(!roster||lastBox!==data.box){
    try{roster=await unseal(key,data.box);lastBox=data.box;} catch {throw problem('BAD_KEY');}
  }
  return {...roster,temporary,states:data.states,used:data.used,warn:data.warn};
}
export async function submitVote(round,choices){
  const {id,device,fp}=await credentials();
  return request({action:'vote',id,round,device:device[round],fp:fp[round],choices});
}
