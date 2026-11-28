// e2e-notes.mjs：随手记 MVP（SPEC-quick-notes）
// N1 老数据（pages 只有 0..4、无 noteIntro）启动后自动补第 6 页 + 落标记
// N2 网格出现第 6 张「随手记」卡，点开后是空态
// N3 输入回车新增：输入框清空、列表新增、写进 notes.json
// N4 再加一条：最新的排最上（倒序）
// N5 删除单条：列表与 notes.json 同步
// N6 重启后记录仍在
// N7 页面管理里能取消随手记页；重启不复活（noteIntro 挡住重复补入）
// 用法：node scripts/e2e-notes.mjs（需先 npm run build；CDP 端口 9321）
// 数据隔离：isolate-userdata.mjs 把 userData 指到 .tmp/e2e-userdata
import { spawn, USER_DATA } from './isolate-userdata.mjs'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const CDP_PORT = 9321
const PREFS = join(USER_DATA, 'prefs.json')
const NOTES = join(USER_DATA, 'notes.json')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let passed = 0
const fail = (msg) => { console.error(`[FAIL] ${msg}`); process.exitCode = 1 }
const ok = (msg) => { console.log(`[PASS] ${msg}`); passed++ }

// 老数据基线：只有 0..4，没有 noteIntro / musicIntro —— 两个迁移都会介入
const PREF_OLD = JSON.stringify({
  pagesCustom: {
    pages: [0, 1, 2, 3, 4],
    collapsed: { pet: true, clock: true, battery: true, net: true, todo: true, bell: true },
    order: ['battery', 'pet', 'clock', 'net', 'todo', 'bell']
  }
}, null, 2)

async function connect() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      const list = await r.json()
      const page = list.find((t) => t.type === 'page' && !t.url.includes('settings.html'))
      if (page) return page.webSocketDebuggerUrl
    } catch { /* 还没起 */ }
    await sleep(500)
  }
  throw new Error('CDP 连不上')
}

function cdp(wsUrl, expression, awaitPromise = false) {
  const ws = new WebSocket(wsUrl)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('cdp timeout')), 15000)
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise } }))
    ws.onmessage = (ev) => {
      const d = JSON.parse(ev.data)
      if (d.id !== 1) return
      clearTimeout(timer)
      if (d.result?.exceptionDetails) {
        reject(new Error(d.result.exceptionDetails.exception?.description ?? 'evaluate error'))
      } else {
        resolve(d.result?.result?.value)
      }
      ws.close()
    }
    ws.onerror = () => { clearTimeout(timer); reject(new Error('ws error')) }
  })
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

async function startApp() {
  const child = spawn(join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', `--remote-debugging-port=${CDP_PORT}`], { cwd: ROOT, env, stdio: 'ignore' })
  const wsUrl = await connect()
  await sleep(1600)
  return { child, wsUrl }
}

async function stopApp(child) {
  child.kill()
  await sleep(1200)
}

/** 确保展开并落在组件网格 */
async function ensureGrid(wsUrl) {
  for (let i = 0; i < 40; i++) {
    const has = await cdp(wsUrl, `!!document.querySelector('.island')`)
    if (has) break
    await sleep(250)
  }
  const expanded = await cdp(wsUrl, `document.querySelector('.island')?.className || ''`)
  if (!String(expanded).includes('expanded')) {
    await cdp(wsUrl, `document.querySelector('.island')?.click(); true`)
    await sleep(700)
  }
  const grid = await cdp(wsUrl, `!!document.querySelector('.widget-grid')`)
  if (!grid) {
    // 可能停在某个功能页：点返回键回网格
    await cdp(wsUrl, `document.querySelector('.panel-back')?.click(); true`)
    await sleep(700)
  }
}

/** 在随手记输入框里打字并回车 */
async function typeAndEnter(wsUrl, text) {
  return cdp(wsUrl, `(() => {
    const el = document.querySelector('.note-input')
    if (!el) return 'no-input'
    el.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(text)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    return 'ok'
  })()`)
}

const prefsBackup = existsSync(PREFS) ? readFileSync(PREFS, 'utf8') : null
const notesBackup = existsSync(NOTES) ? readFileSync(NOTES, 'utf8') : null

let child = null
try {
  writeFileSync(PREFS, PREF_OLD, 'utf8')
  // 清掉上一次可能留下的随手记，保证从空态开始
  writeFileSync(NOTES, JSON.stringify({ notes: [] }, null, 2), 'utf8')
  let started = await startApp()
  child = started.child
  let wsUrl = started.wsUrl

  // ===== N1 迁移 =====
  {
    await sleep(500)
    const prefs = JSON.parse(readFileSync(PREFS, 'utf8'))
    ok('N1a 老数据启动后自动补上随手记页（pages 含 5）',
      Array.isArray(prefs?.pagesCustom?.pages) && prefs.pagesCustom.pages.includes(5),
      JSON.stringify(prefs?.pagesCustom?.pages))
    ok('N1b 补完落了 noteIntro 标记（只补一次）', prefs?.noteIntro === true, String(prefs?.noteIntro))
  }

  // ===== N2 网格卡与空态 =====
  await ensureGrid(wsUrl)
  {
    const cards = await cdp(wsUrl, `document.querySelectorAll('.widget[data-page]').length`)
    ok('N2a 组件网格 6 张卡', cards === 6, `实际 ${cards}`)
    const label = await cdp(wsUrl, `document.querySelector('.widget[data-page="5"] .widget-label')?.textContent || ''`)
    ok('N2b 第 6 张卡是「随手记」', label === '随手记', label)
    await cdp(wsUrl, `document.querySelector('.widget[data-page="5"]')?.click(); true`)
    await sleep(900)
    const panel = await cdp(wsUrl, `!!document.querySelector('.note-panel')`)
    ok('N2c 点卡进入随手记页', panel === true)
    const empty = await cdp(wsUrl, `document.querySelector('.note-empty')?.textContent || ''`)
    ok('N2d 空态文案正确', empty.includes('还没有随手记'), empty)
  }

  // ===== N3 回车新增 =====
  {
    const r = await typeAndEnter(wsUrl, '第一个想法：做一个随手记 MVP')
    ok('N3a 输入框里回车能触发保存', r === 'ok', String(r))
    await sleep(700)
    const items = await cdp(wsUrl, `document.querySelectorAll('.note-item').length`)
    ok('N3b 列表新增 1 条', items === 1, `实际 ${items}`)
    const text = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N3c 列表显示刚输入的正文', text === '第一个想法：做一个随手记 MVP', text)
    const time = await cdp(wsUrl, `document.querySelector('.note-time')?.textContent || ''`)
    ok('N3d 显示时间（HH:mm）', /^\d{2}:\d{2}$/.test(time), time)
    const draft = await cdp(wsUrl, `document.querySelector('.note-input')?.value ?? '<no>'`)
    ok('N3e 保存后输入框已清空', draft === '', String(draft))
    const file = JSON.parse(readFileSync(NOTES, 'utf8'))
    ok('N3f notes.json 已落盘 1 条', file?.notes?.length === 1, JSON.stringify(file))
  }

  // ===== N4 倒序 =====
  {
    await typeAndEnter(wsUrl, '第二个想法：先给用户看形态')
    await sleep(700)
    const list = await cdp(wsUrl, `Array.from(document.querySelectorAll('.note-text')).map(e => e.textContent).join('|')`)
    ok('N4a 最新的一条排在最上', String(list).startsWith('第二个想法'), list)
    const items = await cdp(wsUrl, `document.querySelectorAll('.note-item').length`)
    ok('N4b 共 2 条', items === 2, `实际 ${items}`)
  }

  // ===== N5 删除 =====
  {
    await cdp(wsUrl, `document.querySelector('.note-item .note-del')?.click(); true`)
    await sleep(600)
    const items = await cdp(wsUrl, `document.querySelectorAll('.note-item').length`)
    ok('N5a 删除后剩 1 条', items === 1, `实际 ${items}`)
    const file = JSON.parse(readFileSync(NOTES, 'utf8'))
    ok('N5b notes.json 同步删掉 1 条', file?.notes?.length === 1, JSON.stringify(file))
    const left = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N5c 留下的是较早那条', left === '第一个想法：做一个随手记 MVP', left)
  }

  // ===== N6 重启后仍在 =====
  {
    await stopApp(child)
    child = null
    started = await startApp()
    child = started.child
    wsUrl = started.wsUrl
    await ensureGrid(wsUrl)
    const cards = await cdp(wsUrl, `document.querySelectorAll('.widget[data-page]').length`)
    ok('N6a 重启后仍是 6 张卡（不重复补页）', cards === 6, `实际 ${cards}`)
    await cdp(wsUrl, `document.querySelector('.widget[data-page="5"]')?.click(); true`)
    await sleep(900)
    const left = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N6b 重启后记录还在', left === '第一个想法：做一个随手记 MVP', left)
  }

  // ===== N7 页面管理可关闭且不复活 =====
  {
    await cdp(wsUrl, `window.island.openSettings('pages'); true`)
    await sleep(1800)
    const list = (await fetch(`http://127.0.0.1:${CDP_PORT}/json`).then((r) => r.json())).find((t) => t.type === 'page' && t.url.includes('settings.html'))
    if (!list) {
      fail('N7a 找不到设置窗口')
    } else {
      const ws = new WebSocket(list.webSocketDebuggerUrl)
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
      const evalSettings = (expr) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('settings timeout')), 15000)
        ws.onmessage = (ev) => { const d = JSON.parse(ev.data); if (d.id !== 1) return; clearTimeout(timer); resolve(d.result?.result?.value) }
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } }))
      })
      const rows = await evalSettings(`Array.from(document.querySelectorAll('.pm-row')).filter(r => !r.hasAttribute('data-comp')).map(r => r.textContent).join('|')`)
      ok('N7a 页面管理里出现「随手记」行', String(rows).includes('随手记'), rows)
      await evalSettings(`(() => { const row = Array.from(document.querySelectorAll('.pm-row')).find(r => !r.hasAttribute('data-comp') && r.textContent.includes('随手记')); row?.querySelector('input')?.click(); return true })()`)
      await sleep(900)
      ws.close()
      const prefs = JSON.parse(readFileSync(PREFS, 'utf8'))
      ok('N7b 取消勾选后 prefs 里不再含 5',
        Array.isArray(prefs?.pagesCustom?.pages) && !prefs.pagesCustom.pages.includes(5),
        JSON.stringify(prefs?.pagesCustom?.pages))
      await stopApp(child)
      child = null
      started = await startApp()
      child = started.child
      wsUrl = started.wsUrl
      await sleep(600)
      const after = JSON.parse(readFileSync(PREFS, 'utf8'))
      ok('N7c 关掉后重启不复活（noteIntro 挡住重复补入）',
        Array.isArray(after?.pagesCustom?.pages) && !after.pagesCustom.pages.includes(5),
        JSON.stringify(after?.pagesCustom?.pages))
      await ensureGrid(wsUrl)
      const cards = await cdp(wsUrl, `document.querySelectorAll('.widget[data-page]').length`)
      ok('N7d 岛里只剩 5 张卡', cards === 5, `实际 ${cards}`)
    }
  }
} catch (e) {
  fail('异常：' + (e?.stack ?? e?.message ?? e))
} finally {
  if (child) { try { child.kill() } catch { /* 已退 */ } }
  if (prefsBackup !== null) writeFileSync(PREFS, prefsBackup, 'utf8')
  if (notesBackup !== null) writeFileSync(NOTES, notesBackup, 'utf8')
}

console.log(`\nE2E NOTES: ${process.exitCode ? 'FAIL' : 'PASS'}（${passed} 过）`)
