import {mkdir,writeFile} from 'node:fs/promises';
import {hash,randomKey} from '../src/core.js';
process.umask(0o077);
await mkdir('.private',{recursive:true,mode:0o700});
const admin=randomKey();
await writeFile('.private/credentials.json',JSON.stringify({admin,live:randomKey(),demo:randomKey()}),{flag:'wx',mode:0o600});
await writeFile('.private/admin.sha',await hash(admin),{flag:'wx',mode:0o600});
console.log('本地密钥已生成。请勿将 .private 目录提交或公开。');
