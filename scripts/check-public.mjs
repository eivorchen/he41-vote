import {readFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {meetingId} from '../src/core.js';
const contents=file=>JSON.parse(readFileSync(file,'utf8'));
const secrets=[];
if(existsSync('.private/credentials.json')) {
  for(const v of Object.values(contents('.private/credentials.json'))) secrets.push(v,await meetingId(v));
  secrets.push(readFileSync('.private/admin.sha','utf8').trim());
}
if(existsSync('.private/roster.json'))secrets.push(...contents('.private/roster.json').review);
const paths=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
for(const path of paths){
  if(!/^(docs\/(index\.html|\.nojekyll)|src\/[\w.-]+|scripts\/[\w.-]+|tests\/[\w.-]+|backend\/[\w.-]+|README\.md|THIRD_PARTY\.md|package(-lock)?\.json|\.gitignore)$/.test(path))throw Error('Unexpected tracked file '+path);
  const data=execFileSync('git',['show',':'+path],{encoding:'utf8'});
  if(secrets.some(s=>data.includes(s))||/sb_secret_[A-Za-z0-9_-]{12}|gh[pousr]_[\w-]{20}|[-]{5}BEGIN PRIVATE KEY[-]{5}/.test(data))throw Error('Private data in '+path);
}
console.log('Public file checks passed:',paths.length);
