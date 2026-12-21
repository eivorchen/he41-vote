// Host integration. Always create new synthetic meetings, never use real meeting keys.
import {chromium} from 'playwright';
import jsQR from 'jsqr';
import {PNG} from 'pngjs';
import {pathToFileURL} from 'node:url';
import {mkdir,writeFile,readFile,rm,mkdtemp} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {randomKey,meetingId,request,hash} from '../src/core.js';
import {ballotUrl} from '../src/config.js';
const admin=process.env.ADMIN_KEY;
if(!admin)throw Error('Set ADMIN_KEY');
process.umask(0o077);
await mkdir('.private',{recursive:true});
const dir=await mkdtemp('.private/ui-');
const env={...process.env,VOTE_OUTPUT:dir,VOTE_CONFIG:dir+'/config.json',SYNTHETIC:'1'};
const live=randomKey(),demo=randomKey(),id=await meetingId(live);
const paths=dir+'/主持台.html';
await writeFile(env.VOTE_CONFIG,JSON.stringify({live,demo,admin}));
let browser;
const asserts=[];
function verifyQR(data,key){
  const {width,height,data:pixels}=PNG.sync.read(data);
  const entry=jsQR(new Uint8ClampedArray(pixels),width,height);
  assert(entry && entry.data===ballotUrl(key),'QR decode mismatch');
}
try{
  execFileSync(process.execPath,['scripts/provision.mjs'],{env,stdio:'inherit'});
  execFileSync(process.execPath,['scripts/build.mjs','--host'],{env,stdio:'inherit'});
  verifyQR(await readFile(dir+'/现场二维码.png'),live);
  assert((await readFile(dir+'/投票链接.txt','utf8')).trim()===ballotUrl(live));
  browser=await chromium.launch({channel:'chrome'});
  const p=await browser.newPage({viewport:{width:1180,height:800},locale:'zh-CN'});
  p.setDefaultTimeout(18000);
  p.on('pageerror',e=>asserts.push(e.message));
  const click=selector=>p.locator(selector).click();
  const wait=selector=>p.locator(selector).waitFor({state:'visible'});
  const scope=r=>'[data-card='+r+']';
  const phase=(r,s)=>wait(scope(r)+' .state.'+s);
  const change=async(r,s)=>{
    await click('[data-change='+r+']');
    await click('#confirm');
    await phase(r,s);
  };
  await p.goto(pathToFileURL(paths).href);
  await phase('party','ready');
  await click('#roster');
  assert.equal(await p.locator('ol li').count(),34);
  await click('#cancel');
  await click('[data-mode=demo]');
  await wait('aside');
  await click('#project');
  verifyQR(await p.locator('#modal img').screenshot(),demo);
  await click('#cancel');
  await click('[data-mode=live]');
  await wait('#project');
  await click('[data-change=party]');await click('#back');
  await phase('party','ready');
  await change('review','open');
  await phase('party','ready');
  await change('party','open');
  await click('#project');
  verifyQR(await p.locator('#modal img').screenshot(),live);
  await p.screenshot({path:'.private/qa-projection.png'});
  for(let i=0;i<3;i++){
    for(const round of ['party','review']){
      const choices=round==='party'?[i?1:0,0]:[[0,1,3,5],[1,3,5],[]][i];
      const device=await hash(randomKey());
      await request({action:'vote',round,id,device,fp:'',choices});
    }
  }
  await p.waitForFunction(()=>document.querySelectorAll('#projectStatus span').length===2 &&
    [...document.querySelectorAll('#projectStatus span')].every(x=>x.textContent.includes('3 票')));
  assert.equal(await p.locator('#results tr').count(),0);
  await click('#cancel');
  await change('party','closed');
  assert.deepEqual(await p.locator('tbody td').allTextContents(),['同学01','2','1','同学02','0','3']);
  await phase('review','open');
  const csv=async()=>{
    const [download]=await Promise.all([p.waitForEvent('download'),click('#export')]);
    return (await readFile(await download.path(),'utf8')).trim().split('\r\n');
  };
  assert.deepEqual((await csv()).slice(1),['"同学01","2","1","3"','"同学02","0","3","3"']);
  await change('review','closed');
  assert.equal(await p.locator('tbody tr').count(),34);
  assert.deepEqual((await p.locator('tbody td').allTextContents()).slice(0,15),['1','同学02','2','1','同学04','2','1','同学06','2','4','同学01','1','5','同学03','0']);
  const lines=await csv();assert.equal(lines.length,35);assert.equal(lines[1],'"1","同学02","2","3"');
  await p.locator('#results').evaluate(e=>e.scrollIntoView());
  await p.screenshot({path:'.private/qa-result.png'});
  await p.emulateMedia({media:'print'});
  assert.equal(await p.locator('header').isVisible(),false);
  assert.equal(await p.locator('tbody tr').last().isVisible(),true);
  await p.pdf({path:'.private/qa-print.pdf',preferCSSPageSize:true});
  await p.emulateMedia({media:'screen'});
  await p.reload();
  await phase('review','closed');
  await click('[data-card=review] [data-results]');
  assert.equal(await p.locator('tbody tr').count(),34);
  for(const width of [320,390,768,1024,1440]){
    await p.setViewportSize({width,height:845});
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow '+width);
  }
  await click('[data-mode=demo]');
  await phase('review','ready');await phase('party','ready');
  assert.deepEqual(await p.locator('.amount strong').allInnerTexts(),['0','0']);
  assert.deepEqual(asserts,[]);
  console.log('主持台通过。二维码、名单、投屏收票、演练隔离、两轮开关、赞成数、并列排名、CSV、打印、重载和多尺寸布局均已核对。');
} catch(e) {
  console.error(String(e.stack||e).replaceAll(admin,'[hidden]').replaceAll(live,'[hidden]').replaceAll(demo,'[hidden]'));
  if(browser?.contexts()[0]?.pages()[0])await browser.contexts()[0].pages()[0].screenshot({path:'.private/qa-error.png'});
  process.exitCode=1;
} finally {
  await browser?.close();
  await rm(dir,{recursive:true,force:true});
}
