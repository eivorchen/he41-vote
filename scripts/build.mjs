import {build} from 'esbuild';
import {readFile, writeFile, mkdir, chmod} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import QRCode from 'qrcode';
import {resolve,join} from 'node:path';
import {API_URL,ballotUrl} from '../src/config.js';
import {parseKey} from '../src/core.js';
const host=process.argv.includes('--host');
const name=host?'host':'phone';
const title=host?'现场投票 · 主持台':'现场投票';
const compile=await build({entryPoints:['src/'+name+'.js'],bundle:true,platform:'browser',target:'es2020',
  minify:true,write:false,format:'iife',legalComments:'inline'});
let js=compile.outputFiles[0].text;
const css=await readFile('src/'+name+'.css','utf8');
let dest='docs/index.html';
const configFile=process.env.VOTE_CONFIG||'.private/credentials.json';
if(host) {
  process.umask(0o077);
  const configuration=JSON.parse(await readFile(configFile,'utf8'));
  const {admin,live,demo}=configuration;
  if(![admin,live,demo].every(k=>k&&parseKey(k)===k) || new Set([admin,live,demo]).size!==3) throw Error('请检查主持密钥和会议密钥');
  const dir=resolve(process.env.VOTE_OUTPUT||'.private/host');
  if(dir.startsWith(resolve('docs')) || (dir.startsWith(resolve('.'))&&!dir.startsWith(resolve('.private')+'/')))throw Error('请将主持台保存在公开目录之外');
  await mkdir(dir,{recursive:true,mode:0o700});
  js='const HOST_CONFIG='+JSON.stringify({admin,live,demo})+';\n'+js;
  dest=join(dir,'主持台.html');
  await QRCode.toFile(join(dir,'现场二维码.png'),ballotUrl(live),{width:1200,margin:5,errorCorrectionLevel:'M'});
  await writeFile(join(dir,'投票链接.txt'),ballotUrl(live)+'\n',{mode:0o600});
} else {
  await mkdir('docs',{recursive:true});
  await writeFile('docs/.nojekyll','');
  if(js.includes('HOST_CONFIG')) throw Error('投票端不得包含主持台设置');
}
js=js.replace(/<\/script/gi,'<\\/script');
const integrity=createHash('sha256').update(js).digest('base64');
const csp=`default-src 'none'; script-src 'sha256-${integrity}'; style-src 'unsafe-inline'; img-src data: blob:; connect-src ${new URL(API_URL).origin}; base-uri 'none'; form-action 'none'`;
const licenses=(await readFile("THIRD_PARTY.md","utf8")).replaceAll("--","- -");
const html=`<!doctype html>
<html lang="zh-CN" data-type="software">
<head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="theme-color" content="#f7f9f8">
<meta name="page-type" content="software"><meta name="site-kind" content="software">
<meta name="description" content="扫码进入会议，选择推优入党或团员评议，核对后提交。">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${title}</title><link rel="icon" href="data:,"><style>${css}</style>
</head><body><main id="app"><noscript>请启用 JavaScript 后重新打开。</noscript></main><script>${js}</script><!--${licenses}--></body></html>`;
await writeFile(dest,html,{mode:host?0o600:0o644});
if(host)await chmod(dest,0o600);
console.log(name,Buffer.byteLength(html),'bytes');
