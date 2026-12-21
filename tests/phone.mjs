// Browser acceptance against the deployed API. PHONE_URL can override only the
// page being tested. Always generate a new synthetic meeting and replace its hash.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { API_URL, ballotUrl } from '../src/config.js';
import { randomKey, seal, meetingId, request, ranked } from '../src/core.js';

const admin = process.env.ADMIN_KEY;
if (!admin) throw new Error('请通过 ADMIN_KEY 提供主持密钥。');
const key = randomKey(), id = await meetingId(key);
const review = Array.from({ length: 34 }, (_, i) => '示例' + String(i + 1).padStart(2, '0'));
const party = review.slice(0, 2);
const box = await seal(key, { title: '验收场', party, review });
const pageUrl = new URL(process.env.PHONE_URL || ballotUrl(key));
pageUrl.hash = 'v=' + key;
const entrance = pageUrl.href.split('#')[0];
const host = (action, fields = {}) => request({ id, action, admin, ...fields });
const state = (round, value) => host('state', { round, state: value });
const shots = new URL('../.private/phone-tests/', import.meta.url);
process.umask(0o077);
await mkdir(shots, { recursive: true, mode: 0o700 });

const issues = [], ballots = [];
let browser, lost = 0;
const visible = (page, selector) => page.locator(selector).waitFor({ state: 'visible' });
const tab = (page, round) => page.locator('[data-round="' + round + '"]').click();
const phase = (page, round, status) => visible(page, '[data-status="' + round + '"].' + status);
const pressed = (page, selector) => page.locator(selector + '[aria-pressed=true]').count();

async function capture(page, name) {
  const fits = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth <= root.clientWidth + 1 &&
      [...document.querySelectorAll('button,input,dialog[open]')].every(el => {
        const r = el.getBoundingClientRect();
        return !r.width || (r.left >= -1 && r.right <= root.clientWidth + 1);
      });
  });
  assert(fits, name + ' 出现横向溢出');
  await page.screenshot({ path: fileURLToPath(new URL(name + '.png', shots)), animations: 'disabled' });
}

async function client(width, height, useEntrance = false) {
  const mobile = width < 700;
  const page = await browser.newPage({
    viewport: { width, height }, screen: { width, height }, locale: 'zh-CN',
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(25_000);
  page.on('pageerror', () => issues.push('页面脚本错误'));
  page.on('request', req => {
    const body = req.postData() || '';
    const wire = [req.url().split('#')[0], JSON.stringify(req.headers()), body].join(' ');
    if ([key, admin, '验收场', ...review].some(secret => wire.includes(secret))) {
      issues.push('请求中出现明文密钥或名单');
    }
    if (req.url() !== API_URL || req.method() !== 'POST') return;
    const fields = JSON.parse(body);
    if (fields.id !== id || !['vote', 'status'].includes(fields.action)) issues.push('投票端越权请求');
    if (fields.action === 'vote') ballots.push(fields);
  });
  const response = await page.goto(useEntrance ? entrance : pageUrl.href, { waitUntil: 'domcontentloaded' });
  if (response) assert(response.ok(), '页面加载失败，HTTP ' + response.status());
  if (useEntrance) {
    await visible(page, '#join');
    await capture(page, 'desktop-entry');
    await tab(page, 'review');
    await page.fill('#meeting-link', 'not-a-key');
    await page.click('#join button');
    await visible(page, '#invalid:not(:empty)');
    await page.fill('#meeting-link', pageUrl.href);
    await page.click('#join button');
    await visible(page, '[data-round=review][aria-pressed=true] [data-status]');
  }
  await visible(page, '[data-status=party]');
  assert.equal(await page.locator('h1').innerText(), '验收场');
  return page;
}

async function choose(page, selector) {
  const button = page.locator(selector);
  await button.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await button.click();
}

async function pickParty(page, choices) {
  await visible(page, '[data-person="0"][data-vote="1"]');
  assert.deepEqual(await page.locator('.person h3').allTextContents(), party);
  assert.equal(await pressed(page, '[data-person]'), 0);
  for (const [i, value] of choices.entries()) {
    assert(await page.isDisabled('#preview'), '未逐人表决时应阻止提交');
    await choose(page, '[data-person="' + i + '"][data-vote="' + value + '"]');
  }
  await page.click('#preview');
  const verdicts = await page.locator('#confirmation li strong').allTextContents();
  assert.deepEqual(verdicts, choices.map(v => v ? '赞成' : '不赞成'));
}

async function submit(page, round) {
  await page.click('#submit');
  await phase(page, round, 'done');
  await visible(page, '#receipt');
  assert.equal(await page.locator('#submit,#preview,[data-person],[data-name-index]').count(), 0);
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  const text = await page.locator('body').innerText();
  assert(!review.some(v => text.includes(v) || stored.includes(v)), '回执或浏览器缓存保留了名单');
  assert(!/得票|排名|赞成票|不赞成票|票数/.test(text), '投票端暴露统计');
}

async function run() {
  console.log('手机端验收会议 ID', id);
  await host('create', { n: review.length, box });
  browser = process.env.WEBKIT ? await webkit.launch({headless:true}) : await chromium.launch({channel:"chrome",headless:true});
  const phone = await client(390, 844);
  for (const r of ['party', 'review']) await phase(phone, r, 'ready');
  assert.equal(await phone.locator('#preview').count(), 0);
  await capture(phone, '390-ready');
  await state('party', 'open');
  await state('review', 'open');
  await phone.click('#refresh');
  for (const r of ['party', 'review']) await phase(phone, r, 'open');
  await phone.locator('#notice:empty').waitFor({ state: 'attached' });
  await capture(phone, '390-party');
  await pickParty(phone, [1, 0]);
  await capture(phone, '390-confirm');
  await phone.click('#edit');
  assert.equal(ballots.length, 0, '返回修改时误提交');
  await tab(phone, 'review');
  assert.deepEqual(await phone.locator('[data-name-index] span').allTextContents(), review);
  assert(await phone.isDisabled('#preview'), '空选应先主动确认弃选');
  await capture(phone, '390-review');
  // The first simulated voter may select their own index (0).
  const pick = i => choose(phone, '[data-name-index="' + i + '"]');
  for (const i of [0, 1, 2, 3, 4]) await pick(i);
  assert.equal(await pressed(phone, '[data-name-index]'), 4);
  assert.equal(await pressed(phone, '[data-name-index="4"]'), 0, '未限制第五人');
  await pick(3);
  await pick(33);
  await tab(phone, 'party');
  assert.equal(await pressed(phone, '[data-person]'), 2, '切换栏目丢失推优草稿');
  await phone.click('#preview');

  // Drop only the *response*, after the real backend accepted the vote.
  await phone.route(API_URL, async route => {
    const req = route.request();
    if (req.method() !== 'POST' || req.postDataJSON().action !== 'vote' || lost) {
      return route.continue();
    }
    try {
      const res = await route.fetch({ maxRetries: 0, timeout: 14_000 });
      if (res.ok() && (await res.json()).ok === true) lost++;
    } catch { issues.push('模拟丢包前未能访问投票接口'); }
    await route.abort('failed');
  });
  await submit(phone, 'party');
  assert.equal(lost, 1);
  await phone.unroute(API_URL);
  await phase(phone, 'review', 'open');
  await tab(phone, 'review');
  assert.equal(await pressed(phone, '[data-name-index]'), 4, '投推优票时丢失评议草稿');
  await phone.click('#preview');
  const selected = [0, 1, 2, 33];
  assert.deepEqual(await phone.locator('#confirmation li').allTextContents(), selected.map(i => review[i]));
  await submit(phone, 'review');
  await phone.reload();
  for (const r of ['party', 'review']) {
    await phase(phone, r, 'done');
    await tab(phone, r);
    await visible(phone, '#receipt');
    assert.equal(await phone.locator('#preview').count(), 0, '刷新后可重复投票');
  }
  await capture(phone, '390-complete');
  await phone.close();
  console.log('390px 通过待开始、切换保留草稿、二次核对、限选、模拟丢响应和刷新防重。');

  const small = await client(320, 568);
  await capture(small, '320-party');
  await pickParty(small, [0, 1]);
  await submit(small, 'party');
  await tab(small, 'review');
  await capture(small, '320-review');
  await small.click('#abstain');
  await small.click('#preview');
  assert.match(await small.locator('#confirmation li').innerText(), /不选择任何人/);
  await capture(small, '320-abstain');
  await submit(small, 'review');
  await small.close();

  const pc = await client(1366, 900, true);
  await capture(pc, 'desktop-review');
  await tab(pc, 'party');
  await capture(pc, 'desktop-party');
  const live = await host('admin');
  assert.deepEqual(live.counts, { party: 2, review: 2 });
  assert.deepEqual(live.results, { party: null, review: null });
  const partial = await state('party', 'closed');
  assert.deepEqual(partial.results, { party: [1, 1], review: null });
  const final = await state('review', 'closed');
  const totals = review.map((_, i) => Number(selected.includes(i)));
  assert.deepEqual(final.results.review, totals);
  assert.deepEqual(ranked(review, totals).slice(0, 5).map(row => row.rank), [1, 1, 1, 1, 5]);
  await pc.reload();
  for (const r of ['party', 'review']) {
    await phase(pc, r, 'closed');
    await tab(pc, r);
    assert.equal(await pc.locator('#preview,[data-name-index],[data-person]').count(), 0);
    assert.doesNotMatch(await pc.locator('body').innerText(), /得票|排名|票数|示例/);
  }
  await capture(pc, 'desktop-closed');
  const publicResult = await request({ id, action: 'status' });
  assert.deepEqual(Object.keys(publicResult).sort(), ['box', 'states', 'used', 'warn']);
  assert(publicResult.box === box, '名单返回值未保持密文');
  assert.equal(ballots.length, 4, '重复提交或漏投');
  assert.equal(new Set(ballots.map(v => v.device)).size, 4, '跨轮复用了防重复标记');
  for (const vote of ballots) assert.deepEqual(Object.keys(vote).sort(), ['action','choices','device','fp','id','round']);
  assert.deepEqual(issues, []);
  console.log('320px 和桌面入口、主动弃选、封票、并列名次、投票端结果隔离均通过。');
  console.log('截图位于 .private/phone-tests/。');
}

try {
  await run();
} catch (error) {
  // Playwright call logs may include the complete page URL.
  console.error(String(error.stack || error).replaceAll(key, '[会议密钥]').replaceAll(admin, '[主持密钥]'));
  process.exitCode = 1;
} finally {
  await browser?.close();
}
