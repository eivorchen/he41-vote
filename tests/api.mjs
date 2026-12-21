// Integration test. The caller must supply the Edge endpoint and host secret.
// Each run creates a fresh synthetic meeting. No existing ID is ever accepted.
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const { API_URL, ADMIN_KEY: admin } = process.env;
if (!API_URL || !admin) throw new Error('请设置 API_URL 和 ADMIN_KEY。');
const endpoint = new URL(API_URL);
if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)) {
  throw new Error('远程验收只允许使用 HTTPS。');
}

const token = () => randomBytes(32).toString('hex');
const pair = () => ({ party: token(), review: token() });
const id = token();
const n = 34;
const box = randomBytes(200).toString('base64');
const states = { party: 'ready', review: 'ready' };
const counts = { party: 0, review: 0 };
const results = { party: null, review: null };
const voters = Array.from({ length: n }, (_, i) => ({
  device: pair(), fp: pair(),
  party: [i % 2, Number(i % 3 !== 0)],
  // Include intentional abstentions, self-votes, and the last roster index.
  review: Array.from({ length: i % 5 }, (_, k) => (i + 7 * k) % n),
}));
// Two independent voters have identical browser attributes in each round.
voters[1].fp = voters[0].fp;

let requests = 0;
console.log('仅用于验收的会议 ID', id);

// Compare the whole public response, including the absence of private fields.
// Never log requests or raw server responses, even on failures.
function check(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) throw new Error(label + ' 未通过');
}

async function send(body) {
  if (++requests >= 100) throw new Error('验收超过请求预算');
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, ...body }), signal: AbortSignal.timeout(45_000),
  });
  const data = await response.json().catch(() => null);
  if (!data || (!response.ok && (response.status < 400 || response.status >= 500))) {
    throw new Error(body.action + ' 服务异常，HTTP ' + response.status);
  }
  return { ok: response.ok, data };
}

async function expectResponse(body, expected, label) {
  const response = await send(body);
  const status = response.ok ? '成功' : '拒绝';
  check(response, { ok: !expected.error, data: expected }, label + '（接口返回' + status + '）');
}

function host(action, fields = {}) {
  return expectResponse({ action, admin, ...fields }, { states, counts, results, n, box },
    [action, fields.round, fields.state, '管理端状态、计数与结果'].filter(Boolean).join(' '));
}

function status(device, fp, used, warn) {
  return expectResponse({ action: 'status', device, fp }, { states, box, used, warn },
    '投票端状态、指纹提醒与统计隔离');
}

const no = { party: false, review: false };
const yes = { party: true, review: true };
const wrong = token();
await expectResponse({ action: 'create', admin: wrong, n, box }, { error: 'FORBIDDEN' }, '非法建会');
await host('create', { n, box });
await expectResponse({ action: 'admin' }, { error: 'FORBIDDEN' }, '未授权查票');
await expectResponse({ action: 'state', admin: wrong, round: 'party', state: 'open' },
  { error: 'FORBIDDEN' }, '未授权开票');
console.log('通过管理权限校验，初始两轮均未开放。');

for (const round of ['party', 'review']) {
  const vote = (v, choices = v[round]) => ({
    action: 'vote', round, choices, device: v.device[round], fp: v.fp[round],
  });
  const label = round === 'party' ? '推优' : '评议';
  await expectResponse(vote(voters[1]), { error: 'NOT_OPEN' }, label + '提前投票');
  states[round] = 'open';
  await host('state', { round, state: 'open' });

  const bad = round === 'party'
    ? [[1], [1, 2]]
    : [[1, 1], [0, 1, 2, 3, 4], [n], [-1], [1.5]];
  for (const choices of bad) {
    await expectResponse(vote(voters[1], choices), { error: 'INVALID' },
      label + '拦截无效选票 ' + JSON.stringify(choices));
  }

  // Exercise the write race with a duplicate in flight alongside all 34 voters.
  const batch = voters.map(v => vote(v));
  batch.push(batch[4]);
  const settled = await Promise.allSettled(batch.map(send));
  const failure = settled.find(item => item.status === 'rejected');
  if (failure) throw failure.reason;
  const responses = settled.map(item => item.value);
  const success = { ok: true, data: { ok: true } };
  const duplicate = { ok: false, data: { error: 'DUPLICATE' } };
  const repeated = [responses[4], responses[n]].sort((a, b) => Number(b.ok) - Number(a.ok));
  check(repeated, [success, duplicate], label + '并发双击只计一次');
  for (let i = 0; i < n; i++) {
    if (i !== 4) check(responses[i], success, label + '第 ' + (i + 1) + ' 位模拟投票');
  }

  counts[round] = n;
  await host('admin');
  const used = { party: true, review: round === 'review' };
  await status(voters[0].device, voters[0].fp, used, no);
  const fresh = pair();
  await status(fresh, { ...pair(), [round]: voters[0].fp[round] }, no, { ...no, [round]: true });

  states[round] = 'closed';
  results[round] = round === 'party'
    ? [0, 1].map(i => voters.filter(v => v.party[i] === 1).length)
    : voters.map((_, i) => voters.filter(v => v.review.includes(i)).length);
  await host('state', { round, state: 'closed' });
  await expectResponse({ ...vote(voters[1]), device: fresh[round] },
    { error: 'NOT_OPEN' }, label + '截止后提交');
  await expectResponse({ action: 'state', admin, round, state: 'open' },
    { error: 'CONFLICT' }, label + '截止后重开');
  console.log(label, '通过 34 人并发、重复提交、同指纹独立投票、票型、开关与逐人计数校验。');
}

await status(voters[0].device, voters[0].fp, yes, no);
await host('admin');
console.log('验收通过，共', requests, '次请求。两轮各收 34 票，推优赞成票', results.party,
  '，评议总勾选数', results.review.reduce((a, b) => a + b, 0), '。');
