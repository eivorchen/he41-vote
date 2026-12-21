import {createElement,Vote,UsersRound,UserRoundCheck,Download,Printer,ScanLine,RefreshCw,Copy,Check,LockKeyhole,X,ListChecks} from 'lucide';
import QRCode from 'qrcode';
import {ballotUrl} from './config.js';
import {meetingId,request,unseal,summarize,csvReport} from './core.js';

const {admin,live,demo}=HOST_CONFIG;
const root=document.querySelector('main');
const rounds=['party','review'];
const title={party:'推优入党',review:'团员评议'};
const labels={ready:'待开始',open:'投票中',closed:'已结束'};
const icon=g=>createElement(g,{'aria-hidden':'true'}).outerHTML;
const esc=s=>String(s).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const $=id=>document.getElementById(id);
let mode='live', current=null, lock=false, timer=null, generation=0, chart='party', cachedQR={}, toastId;
function key(){return mode==='live'?live:demo;}
const link=()=>ballotUrl(key());
const isDemo=()=>mode==='demo';
function flash(text) {
  $('notice').textContent=text;
  clearTimeout(toastId);
  toastId=setTimeout(()=>$('notice').textContent='',3400);
}
function shell(){
  root.innerHTML=`<header><div class="brand"><span>${icon(Vote)}</span>现场投票 <b>主持台</b></div>
    <nav aria-label="选择会场"><button data-mode="live" aria-pressed="${!isDemo()}">正式会场</button><button data-mode="demo" aria-pressed="${isDemo()}">演练场</button></nav></header>
    <div id="statusLine"><h1 id="title">连接会场中…</h1>
      <div class="sync"><span id="stamp" role="status"></span><button id="refresh" aria-label="刷新状态">${icon(RefreshCw)}刷新</button></div>
    </div>
    <div id="error" role="alert"></div>
    <section id="board"></section><section id="results"></section>
    <footer>${icon(LockKeyhole)}主持台含管理密钥，仅在本机使用。只分享投票链接或二维码。</footer>
    <div id="notice" role="status"></div><dialog id="modal" aria-labelledby="mtitle"></dialog>`;
  root.className=mode;
}
function card(r,d) {
  const st=d.states[r];
  const sub=r==='party'? d.party.map(esc).join('、')+'，逐人表决' : d.n+' 人可选，含本人，最多 4 人';
  return `<article class="control" data-card="${r}"><div class="row"><h2>${icon(r==='party'?UserRoundCheck:UsersRound)}${title[r]}</h2>
   <span class="state ${st}">${labels[st]}</span></div>
   <p>${sub}</p><div class="row bottom">
   <div class="amount"><strong>${d.counts[r]}</strong> 张选票</div>
   ${st==='closed'?`<button data-results="${r}">查看结果</button>`:`<button class="${st==='ready'?'primary':'stop'}" data-change="${r}">${st==='ready'?'开始投票':'结束投票'}</button>`}</div></article>`;
}
function board(d) {
  $('title').textContent=d.title+(isDemo()?' · 模拟投票':' · 会议投票');
  $('board').innerHTML=`${isDemo()?'<aside>当前为演练场，使用虚拟名单。演练投票不计入正式结果。</aside>':''}
    <div class="workspace">
      <article class="qr"><h2>${isDemo()?'演练二维码':'现场二维码'}</h2>
      <p>扫码后可在两项投票之间切换</p>
      <img width="248" height="248" src="${cachedQR[mode]}" alt="投票二维码">
      <div class="actions"><button class="primary" id="project">${icon(ScanLine)}投屏</button><button id="copy">${icon(Copy)}复制链接</button></div></article>
      <div class="controls">${rounds.map(r=>card(r,d)).join('')}</div>
    </div>
    <div class="hint"><button id="roster">${icon(ListChecks)}核对名单（${d.n} 人）</button>
    <span>两轮独立开关，截止后才显示该轮结果。</span></div>`;
  if(d.states[chart]!=='closed') chart=rounds.find(r=>d.states[r]==='closed')||'party';
  results();
}
function results(){
  const d=current;
  if (d.states[chart]!=='closed') { $('results').replaceChildren();return; }
  const list=summarize(d,chart),party=chart==='party',count=d.counts[chart];
  const tabs=rounds.filter(r=>d.states[r]==='closed').map(r=>`<button aria-pressed="${chart===r}" data-results="${r}">${title[r]}</button>`).join('');
  $('results').innerHTML=`<article><div class="row toolbar"><h2>投票结果</h2><nav>${tabs}</nav>
     <div class="actions"><button id="export">${icon(Download)}导出 CSV</button><button id="print">${icon(Printer)}打印</button></div></div>
     <h3 class="printOnly">${esc(d.title)}　${title[chart]}</h3>
     <p>共收到 ${count} 张选票${party?'，按名单顺序显示。':'，合计 '+list.reduce((v,x)=>v+x.votes,0)+' 次勾选。同票并列，按原名单顺序显示。'}</p>
     <table><thead><tr>${party?'<th>姓名</th><th>赞成票</th><th>不赞成票</th>':'<th>排名</th><th>姓名</th><th>得票数</th>'}</tr></thead>
     <tbody>${list.map(x=>party?`<tr><td>${esc(x.name)}</td><td>${x.yes}</td><td>${x.no}</td></tr>`:
       `<tr><td>${x.rank}</td><td>${esc(x.name)}</td><td><i style="--portion:${x.votes*100/(count||1)}%"></i>${x.votes}</td></tr>`).join('')}</tbody></table></article>`;
}
function dialog(html,kind='') {
  const m=$('modal');
  m.className=kind;
  m.innerHTML=`<button type="button" id="cancel" aria-label="关闭">${icon(X)}</button>${html}`;
  m.showModal();
}
function screenText(){
  if(!$('projectStatus')||!current)return;
  $('projectStatus').innerHTML=rounds.map(r=>`<div><b>${title[r]}</b><span>${labels[current.states[r]]}　${current.counts[r]} 票</span></div>`).join('');
}
function project(){
  dialog(`<h2 id="mtitle">${esc(current.title)} · ${isDemo()?'模拟投票':'扫码投票'}</h2>
    <img src="${cachedQR[mode]}" alt="手机扫码投票"><div id="projectStatus"></div><p id="projectError" role="alert"></p>`,'projector');
  screenText();
}
function confirmChange(r) {
  const d=current,opening=d.states[r]==='ready';
  if(!opening&&d.states[r]!=='open')return;
  const verb=opening?'开始':'结束';
  const action=verb+title[r];
  dialog(`<div class="scope">${esc(d.title)} · ${isDemo()?'演练场':'正式会场'}</div>
   <h2 id="mtitle">确认${action}？</h2><p>${opening?'持有本场链接的同学将可以提交本轮选票。':
   '已收到 '+d.counts[r]+' 张选票。截止后不能补投或重开，请先核实投票人数。'}</p>
   <div class="actions"><button id="back" autofocus>返回</button><button id="confirm" class="${opening?'primary':'stop'}">确认${verb}</button></div>`,'confirm');
  $('confirm').onclick=()=>{
    if(lock)return;
    $('modal').close();
    update({round:r,state:opening?'open':'closed'});
  };
}
function showNames(){
  dialog(`<h2 id="mtitle">评议名单（${current.n} 人）</h2>
    <p>推优人选为${current.party.map(esc).join('、')}。</p>
    <ol>${current.review.map(name=>`<li>${esc(name)}</li>`).join('')}</ol>`,'roster');
}
function schedule(){
  clearTimeout(timer);
  if(!document.hidden&&(!current||rounds.some(r=>current.states[r]!=='closed'))) {
    timer=setTimeout(()=>update(),current&&rounds.some(r=>current.states[r]==='open')?4000:15000);
  }
}
async function update(change) {
  if(lock)return;
  clearTimeout(timer);
  const t=++generation,secret=key();
  const busy=Boolean(change);
  if(busy){
    lock=true;
    root.querySelectorAll('button').forEach(b=>b.disabled=true);
    $('stamp').textContent='正在更新…';
  }
  try {
    const id=await meetingId(secret);
    const data=await request({action:busy?'state':'admin',id,admin,...change});
    if(t!==generation)return;
    const roster=await unseal(secret,data.box);
    if(roster.review.length!==data.n) throw Error('名单人数不一致，请核对原始数据。');
    if(!cachedQR[mode])cachedQR[mode]=await QRCode.toDataURL(link(),{width:980,margin:4,errorCorrectionLevel:'M'});
    if(t!==generation)return;
    const changed=busy||!current||rounds.some(r=>data.states[r]!==current.states[r]||data.counts[r]!==current.counts[r]);
    current={...roster,...data};
    if(change?.state==='closed')chart=change.round;
    if(changed)board(current);
    screenText();
    if($('projectError'))$('projectError').textContent='';
    $('stamp').textContent='已同步 '+new Date().toLocaleTimeString('zh-CN',{hour12:false});
    $('error').textContent='';
    if(busy)flash(title[change.round]+(change.state==='open'?'已开始':'已结束'));
  }catch(e){
    if(t!==generation)return;
    $('error').textContent=(busy?'操作结果暂未确认，请先刷新核实。':'')+e.message;
    $('stamp').textContent='同步失败';
    if($('projectError'))$('projectError').textContent='网络异常，票数暂未更新';
  }finally{
    if(t===generation){
      lock=false;
      root.querySelectorAll('button:disabled').forEach(b=>b.disabled=false);
      schedule();
    }
  }
}
async function copyLink(){
  const value=link();
  try{await navigator.clipboard.writeText(value);flash('投票链接已复制');}
  catch{dialog('<h2 id="mtitle">复制投票链接</h2><textarea aria-label="投票链接" id="url" readonly></textarea>');$('url').value=value;$('url').select();}
}
function save() {
  const a=document.createElement('a');
  a.download=current.title+'-'+title[chart]+'-统计.csv';
  a.href=URL.createObjectURL(new Blob([csvReport(current,chart)],{type:'text/csv;charset=utf-8'}));
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
root.addEventListener('click',e=>{
  const btn=e.target.closest('button');
  if(!btn||lock)return;
  const {mode:next,change,results:r}=btn.dataset;
  if(next && next!==mode) {mode=next;current=null;chart='party';shell();update();return;}
  if(btn.id==='refresh')return update();
  if(['cancel','back'].includes(btn.id))return $('modal').close();
  if(!current)return;
  if(change)return confirmChange(change);
  if(r){chart=r;results();$('results').scrollIntoView({block:'start'});return;}
  switch(btn.id){
    case 'roster':return showNames();
    case 'project':return project();
    case 'copy':return copyLink();
    case 'export':return save();
    case 'print':return window.print();
  }
});
document.addEventListener('visibilitychange',()=>document.hidden?clearTimeout(timer):update());
window.addEventListener('online',()=>update());
shell();update();
