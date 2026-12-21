import {
  createElement, Vote, Clock3, LockKeyhole, Check, X,
  RefreshCw, ScanLine, ShieldCheck, WifiOff, CircleAlert, LoaderCircle, CircleCheck,
} from 'lucide'
import { getStatus, submitVote, readKey, openLink } from './client.js'

const app = document.getElementById('app')
const $ = id => document.getElementById(id)
const rounds = ['party', 'review']
const titles = { party: '推优入党', review: '团员评议' }
const labels = { ready: '待开始', open: '投票中', closed: '已结束', done: '已投票' }

const icon = node => createElement(node, { 'aria-hidden': 'true', focusable: 'false' }).outerHTML
const html = value => String(value).replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[ch])
const key = readKey()
const party = [null, null]
const review = new Set()
const submitted = new Set()
const uncertain = new Set()
let abstain = false
let data = null
let round = 'party'
let checking = false
let sending = false
let timer
let flashTimer
let request = 0

// Never persist a selection. The only navigation preference lives for one page load.
function restoreRound() {
  try {
    const tab = sessionStorage.getItem('vote.preferred')
    sessionStorage.removeItem('vote.preferred')
    return rounds.includes(tab) && tab
  } catch { return false }
}

function heading(title, refresh = true) {
  return `<header>
    <div class="emblem">${icon(Vote)}</div>
    <h1>${html(title)}</h1>${refresh ? privacy : ''}
    ${refresh ? `<button class="refresh" id="refresh">${icon(RefreshCw)}<span>刷新</span></button>` : ''}
  </header>`
}

function phase(r) {
  if (submitted.has(r) || data.used[r]) return 'done'
  return data.states[r]
}

function tabs() {
  return `<nav aria-label="投票栏目">${rounds.map(r => {
    const state = data ? phase(r) : ''
    return `<button data-round="${r}" aria-pressed="${round === r}" aria-controls="panel">
      <span>${titles[r]}</span>
      ${state ? `<small class="${state}" data-status="${r}">${labels[state]}</small>` : ''}
    </button>`
  }).join('')}</nav>`
}

const privacy = `<details id="privacy"><summary>匿名投票</summary><div>${icon(ShieldCheck)}<p>不登记投票人姓名或学号。每轮用浏览器标记防止重复，设备特征仅作提醒。主持人只看汇总。</p></div></details>`
const dialog = document.createElement('dialog')
dialog.id = 'confirmation'
dialog.setAttribute('aria-labelledby', 'confirm-title')
const notice = document.createElement('div')
notice.id = 'notice'
notice.setAttribute('role', 'status')
document.body.append(dialog, notice)

function flash(message) {
  clearTimeout(flashTimer)
  notice.textContent = message
  flashTimer = setTimeout(() => { notice.textContent = '' }, 2800)
}

function entrance() {
  app.innerHTML = `${heading('现场投票', false)}${tabs()}
    <section id="panel" class="paper join">
      <div class="stamp">${icon(ScanLine)}</div>
      <h2>扫描现场二维码</h2>

      <form id="join">
        <label for="meeting-link">或粘贴会议链接</label>
        <input id="meeting-link" placeholder="会议链接或密钥" autocomplete="off" autocapitalize="off"
          spellcheck="false" maxlength="1024" required>
        <p id="invalid" role="alert"></p>
        <button class="primary" type="submit">进入${titles[round]}</button>
      </form>
    </section>`
  $('join').addEventListener('submit', e => {
    e.preventDefault()
    try { sessionStorage.setItem('vote.preferred', round) } catch { /* optional */ }
    if (!openLink($('meeting-link').value.trim())) {
      $('invalid').textContent = '链接或密钥格式不正确，请重新粘贴或扫码。'
      $('meeting-link').focus()
    }
  })
}

function waiting() {
  const state = phase(round)
  const done = state === 'done'
  const ready = state === 'ready'
  const other = round === 'party' ? 'review' : 'party'
  const both = done && phase(other) === 'done'
  const message = done ? (both ? '两项投票均已完成，可以关闭页面。' : '选票已收到。')
    : ready ? '主持人开始投票后，页面会自动更新。' : '本轮不再接收选票。'
  return `<div class="paper waiting" ${done ? 'id="receipt"' : ''} role="status">
    <div class="stamp ${done ? 'success' : ''}">${icon(done ? CircleCheck : ready ? Clock3 : LockKeyhole)}</div>
    <h2>${titles[round]}${done ? '已投票' : ready ? '尚未开始' : '已结束'}</h2>
    <p>${message}</p>
    ${!both && phase(other) === 'open' ? `<button class="primary" data-next="${other}">进入${titles[other]}</button>` : ''}
  </div>`
}

function partyForm() {
  return `<div class="paper ballot">
    <h2 class="sr">请对两位同学分别表决</h2>
    ${data.party.map((name, i) => `
      <div class="person" role="group" aria-label="${html(name)}">
        <h3>${html(name)}</h3>
        <div class="pair">${[1, 0].map(v => `
          <button data-person="${i}" data-vote="${v}" aria-pressed="${party[i] === v}">
            ${icon(v ? Check : X)}${v ? '赞成' : '不赞成'}
          </button>`).join('')}
        </div>
      </div>`).join('')}
  </div>`
}

function reviewForm() {
  return `<div class="paper ballot">
    <div class="review-head">
      <h2>最多选 4 人，可选自己</h2>
      <button id="abstain" aria-pressed="${abstain}"><i>${icon(Check)}</i>本轮弃选</button>
    </div>
    <div class="names" role="group" aria-label="评议名单">${data.review.map((name, i) => `
      <button data-name-index="${i}" aria-pressed="${review.has(i)}">
        <i>${icon(Check)}</i><span>${html(name)}</span>
      </button>`).join('')}
    </div>
  </div>`
}

function render() {
  const open = phase(round) === 'open'
  const warning = open && data.temporary ? '<p class="warning">浏览器仅能临时记住投票状态。提交后请勿重复扫码。</p>' : open && data.warn?.[round] ? `
    <p class="warning">${icon(CircleAlert)}<span>相似设备已投票。若你尚未投票，可以继续。</span></p>` : ''
  app.innerHTML = `${heading(data.title)}${tabs()}
    <p id="connection" role="alert"></p>
    <section id="panel" aria-label="${titles[round]}">
      ${warning}${open ? (round === 'party' ? partyForm() : reviewForm()) : waiting()}
    </section>
    ${open ? `<div class="dock"><div class="actions">
      <div id="selection" aria-live="polite"></div>
      <button class="primary" id="preview">核对选票</button>
    </div></div>` : ''}`
  app.classList.toggle('voting', open)
  if (open) updateSelection()
  if (uncertain.has(round)) connection('暂时无法确认提交结果，请先刷新核实，避免重复投票。')
}

function updateSelection() {
  const first = round === 'party'
  const count = first ? party.filter(x => x !== null).length : review.size
  $('selection').innerHTML = !first && abstain ? '<strong>本轮弃选</strong>'
    : `${first ? '已表决' : '已选'} <strong>${count}</strong> / ${first ? 2 : 4} 人`
  $('preview').disabled = uncertain.has(round) || (first ? count !== 2 : !abstain && !count)
  if (first) {
    app.querySelectorAll('[data-person]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(party[+btn.dataset.person] === +btn.dataset.vote))
    })
  } else {
    $('abstain').setAttribute('aria-pressed', String(abstain))
    app.querySelectorAll('[data-name-index]').forEach(btn => {
      const selected = review.has(+btn.dataset.nameIndex)
      btn.setAttribute('aria-pressed', String(selected))
      btn.classList.toggle('limit', !selected && review.size === 4)
    })
  }
}

function closeConfirmation() {
  if (sending || !dialog.hasAttribute('open')) return
  if (dialog.close) dialog.close()
  else dialog.removeAttribute('open')
  app.removeAttribute('inert')
  document.body.classList.remove('confirming')
  dialog.replaceChildren()
  $('preview')?.focus({ preventScroll: true })
  schedule()
}

function confirmBallot() {
  if ($('preview').disabled) return
  const empty = round === 'review' && abstain
  const summary = round === 'party'
    ? data.party.map((name, i) => `<li>${html(name)}<strong>${party[i] ? '赞成' : '不赞成'}</strong></li>`).join('')
    : empty ? '<li>本轮不选择任何人</li>' : [...review].map(i => `<li>${html(data.review[i])}${icon(Check)}</li>`).join('')
  dialog.innerHTML = `
    <h2 id="confirm-title">${empty ? '确认本轮弃选？' : '核对' + titles[round] + '选票'}</h2>
    <ul>${summary}</ul>
    <p>提交后不可修改。</p>
    <div class="pair">
      <button id="edit" autofocus>返回修改</button>
      <button id="submit" class="primary">${empty ? '确认弃选' : '确认提交'}</button>
    </div>`
  document.body.classList.add('confirming')
  app.setAttribute('inert', '')
  if (dialog.showModal) dialog.showModal()
  else dialog.setAttribute('open', '')
  $('edit').addEventListener('click', closeConfirmation)
  $('submit').addEventListener('click', send)
}

dialog.addEventListener('cancel', event => {
  event.preventDefault()
  closeConfirmation()
})

function switchTo(next) {
  if (next === round) return
  round = next
  if (!data) {
    app.querySelector('nav').outerHTML = tabs()
    app.querySelector('#join button').textContent = '进入' + titles[next]
  } else {
    render()
    refresh()
  }
  app.querySelector(`[data-round="${next}"]`).focus({ preventScroll: true })
  window.scrollTo(0, 0)
}

app.addEventListener('click', e => {
  const privacyDetail = $('privacy')
  if (privacyDetail && !privacyDetail.contains(e.target)) privacyDetail.open = false
  const btn = e.target.closest('button')
  if (!btn || sending || dialog.hasAttribute('open')) return
  const { round: next, nameIndex, person, vote } = btn.dataset
  if (next || btn.dataset.next) return switchTo(next || btn.dataset.next)
  if (btn.id === 'refresh' || btn.id === 'retry') return refresh(true)
  if (btn.id === 'preview') return confirmBallot()
  if (person !== undefined) party[+person] = +vote
  else if (nameIndex !== undefined) {
    const i = +nameIndex
    if (review.has(i)) review.delete(i)
    else if (review.size < 4) review.add(i)
    else return flash('最多选择 4 人，请先取消一位再更换。')
    abstain = false
  } else if (btn.id === 'abstain') {
    if (review.size) return flash('请先取消已选的同学，再选择弃选。')
    abstain = !abstain
  } else return
  updateSelection()
})

function connection(message) {
  if ($('connection')) $('connection').textContent = message
}

function clearDraft(r) {
  if (r === 'party') party.fill(null)
  else { review.clear(); abstain = false }
}

function acceptStatus(fresh) {
  const old = data
  const needsRender = !old || uncertain.size > 0 || rounds.some(r =>
    fresh.states[r] !== old.states[r] || fresh.used[r] !== old.used[r] || fresh.warn?.[r] !== old.warn?.[r])
  data = fresh
  rounds.forEach(r => {
    if (fresh.used[r]) submitted.add(r)
    if (phase(r) !== 'open') clearDraft(r)
  })
  if (!old) round = restoreRound() || rounds.find(r => phase(r) === 'open') || 'party'
  const retry = uncertain.has(round) && phase(round) === 'open'
  uncertain.clear()
  if (needsRender) render()
  connection(retry ? '尚未查到已投记录。请核对选票后重试。' : '')
}

function schedule() {
  clearTimeout(timer)
  if (!key || document.hidden || (data && rounds.every(r => ['done', 'closed'].includes(phase(r))))) return
  const delay = !data ? 20000 : rounds.some(r => phase(r) === 'ready') ? 8000 : 15000
  timer = setTimeout(() => refresh(), delay)
}

async function refresh(manual = false) {
  if (sending || checking || dialog.hasAttribute('open') || !key) return
  const ticket = ++request
  checking = true
  if (manual) $('refresh')?.classList.add('busy')
  try {
    const fresh = await getStatus()
    if (ticket !== request || dialog.hasAttribute('open')) return
    acceptStatus(fresh)
    if (manual) flash('已更新投票状态')
  } catch (err) {
    if (ticket !== request) return
    if (!data) {
      app.innerHTML = `${heading('现场投票', false)}<section class="paper waiting">
        <div class="stamp">${icon(err.code === 'NOT_FOUND' ? ScanLine : WifiOff)}</div>
        <h2>暂时无法进入会议</h2><p>${html(err.message)}</p>
        <button class="primary" id="retry">重新加载</button>
      </section>`
    } else if (!uncertain.has(round)) {
      connection('状态更新失败，请检查网络后刷新。')
    }
    if (manual) flash('刷新失败，请稍后再试。')
  } finally {
    if (ticket === request) {
      checking = false
      $('refresh')?.classList.remove('busy')
      schedule()
    }
  }
}

async function send() {
  if (sending) return
  sending = true
  // A status request started before this submission must not overwrite its receipt.
  request++
  checking = false
  $('submit').disabled = $('edit').disabled = true
  $('submit').textContent = '正在提交…'
  let problem
  let fresh
  try {
    await submitVote(round, round === 'party' ? [...party] : [...review])
    submitted.add(round)
  } catch (err) {
    if (err.code === 'DUPLICATE') submitted.add(round)
    else {
      $('submit').textContent = '正在核实…'
      try {
        fresh = await getStatus()
        if (!fresh.used[round] && fresh.states[round] === 'open') problem = err.message
      } catch {
        uncertain.add(round)
      }
    }
  }
  sending = false
  closeConfirmation()
  if (fresh) acceptStatus(fresh)
  if (submitted.has(round)) clearDraft(round)
  render()
  if (problem) connection(problem)
  window.scrollTo(0, 0)
  schedule()
}

if (!key) entrance()
else {
  app.innerHTML = `<div class="loading" role="status">${icon(LoaderCircle)}正在加载选票…</div>`
  refresh()
  document.addEventListener('visibilitychange', () => document.hidden ? clearTimeout(timer) : refresh())
  window.addEventListener('online', () => refresh())
  window.addEventListener('pageshow', e => { if (e.persisted) refresh() })
}
