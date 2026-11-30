// e2e-quick-capture.mjs：SPEC-quick-capture 验证
//
// 覆盖：
//   Q1 呼出独立小窗、输入框聚焦，岛不展开
//   Q2 回车保存为今天无时间的日程，小窗收起
//   Q3 再次呼出清空上次输入；Esc 收起且不写数据
//   Q4 空内容回车不保存
//   Q5 设置 → 快捷键显示「快速记一条」与默认组合
//
// 用法：node scripts/e2e-quick-capture.mjs（自动启动 electron，CDP 端口 9321）
// 会临时改写隔离库里的 schedule.json / prefs.json / todos.json，结束时恢复。
import { spawn } from './isolate-userdata.mjs'
import { writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const CDP_PORT = 9321
const USER_DATA = join(process.env.APPDATA, 'lingdong-island')
const SCHEDULE_JSON = join(USER_DATA, 'schedule.json')
const PREFS_JSON = join(USER_DATA, 'prefs.json')
const TODOS_JSON = join(USER_DATA, 'todos.json')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function localDay(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const todayKey = localDay(new Date())

async function connect(urlPart = '') {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      const list = await r.json()
      const page = list.find(
        (t) =>
          t.type === 'page' &&
          !t.url.startsWith('devtools') &&
          (urlPart === '' ? !t.url.includes('settings.html') && !t.url.includes('quick.html') : t.url.includes(urlPart))
      )
      if (page) return page.webSocketDebuggerUrl
    } catch {
      /* 还没起 */
    }
    await sleep(500)
  }
  throw new Error('CDP 连不上（' + (urlPart || 'island') + '）')
}

function cdp(wsUrl, expression) {
  const ws = new WebSocket(wsUrl)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('cdp timeout')), 20000)
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true }
        })
      )
    ws.onmessage = (ev) => {
      const data = JSON.parse(ev.data)
      if (data.id !== 1) return
      clearTimeout(timer)
      if (data.result?.exceptionDetails) {
        reject(
          new Error(
            '页面异常: ' +
              (data.result.exceptionDetails.exception?.description ?? data.result.exceptionDetails.text)
          )
        )
      } else {
        resolve(data.result?.result?.value)
      }
      ws.close()
    }
    ws.onerror = () => {
      clearTimeout(timer)
      reject(new Error('ws error'))
    }
  })
}

function assert(cond, msg) {
  if (!cond) throw new Error('FAIL: ' + msg)
}
function readSchedule() {
  try {
    return JSON.parse(readFileSync(SCHEDULE_JSON, 'utf8')).items ?? []
  } catch {
    return []
  }
}
const findText = (text) => readSchedule().find((i) => i.text === text)

async function waitFor(fn, label, tries = 24) {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return true
    await sleep(250)
  }
  throw new Error('FAIL: 超时未满足 ' + label)
}

const setInput = (value) => `(() => {
  const inp = document.querySelector('.quick-input')
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  set.call(inp, ${JSON.stringify(value)})
  inp.dispatchEvent(new Event('input', { bubbles: true }))
  inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  return 1
})()`

const main = async () => {
  const backups = [SCHEDULE_JSON, PREFS_JSON, TODOS_JSON].map((f) => [
    f,
    existsSync(f) ? readFileSync(f, 'utf8') : null
  ])
  for (const f of [SCHEDULE_JSON, PREFS_JSON, TODOS_JSON]) if (existsSync(f)) unlinkSync(f)
  writeFileSync(TODOS_JSON, JSON.stringify({ todos: [] }, null, 2), 'utf8')
  writeFileSync(PREFS_JSON, JSON.stringify({}, null, 2), 'utf8')
  writeFileSync(SCHEDULE_JSON, JSON.stringify({ items: [] }, null, 2), 'utf8')

  const exe = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(exe, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: ROOT,
    env,
    stdio: 'ignore'
  })

  const restore = () => {
    try {
      for (const [f, raw] of backups) {
        if (raw !== null) writeFileSync(f, raw, 'utf8')
        else if (existsSync(f)) unlinkSync(f)
      }
      console.log('[收尾] schedule.json / prefs.json / todos.json 已恢复')
    } catch (e) {
      console.error('[收尾] 恢复失败:', e.message)
    }
  }

  try {
    const islandWs = await connect()
    await sleep(800)

    // —— Q1 呼出 ——
    await cdp(islandWs, `window.island.quickCaptureOpen()`)
    const quickWs = await connect('quick.html')
    await waitFor(
      async () => (await cdp(quickWs, `document.activeElement?.className`)) === 'quick-input',
      'Q1 输入框聚焦'
    )
    const islandExpanded = await cdp(islandWs, `!!document.querySelector('.island.expanded')`)
    assert(islandExpanded === false, 'Q1 呼出小窗不应展开岛')
    console.log('[1] Q1 通过：小窗呼出、输入框聚焦、岛未展开')

    // —— Q2 回车保存 ——
    await cdp(quickWs, setInput('快速记一条-测试'))
    await waitFor(async () => findText('快速记一条-测试') !== undefined, 'Q2 写入日程')
    const saved = findText('快速记一条-测试')
    assert(saved.day === todayKey, 'Q2 应存为今天，实际 ' + saved.day)
    assert(saved.time === null, 'Q2 不应带时间，实际 ' + saved.time)
    await waitFor(async () => (await cdp(quickWs, `document.visibilityState`)) === 'hidden', 'Q2 小窗收起')
    console.log('[2] Q2 通过：回车存为今天的日程并收起')

    // —— Q3 再次呼出清空 + Esc 取消 ——
    await cdp(islandWs, `window.island.quickCaptureOpen()`)
    await waitFor(
      async () => (await cdp(quickWs, `document.visibilityState`)) === 'visible',
      'Q3 小窗再次显示'
    )
    const cleared = await cdp(quickWs, `document.querySelector('.quick-input').value`)
    assert(cleared === '', 'Q3 再次呼出应清空输入，实际 ' + JSON.stringify(cleared))
    const beforeEsc = readSchedule().length
    await cdp(
      quickWs,
      `(document.querySelector('.quick-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), 1)`
    )
    await waitFor(async () => (await cdp(quickWs, `document.visibilityState`)) === 'hidden', 'Q3 Esc 收起')
    assert(readSchedule().length === beforeEsc, 'Q3 Esc 不应写数据')
    console.log('[3] Q3 通过：清空输入、Esc 收起且不保存')

    // —— Q4 空内容回车 ——
    await cdp(islandWs, `window.island.quickCaptureOpen()`)
    await waitFor(
      async () => (await cdp(quickWs, `document.visibilityState`)) === 'visible',
      'Q4 小窗显示'
    )
    const beforeEmpty = readSchedule().length
    await cdp(quickWs, setInput('   '))
    await sleep(500)
    assert(readSchedule().length === beforeEmpty, 'Q4 空内容不应写数据')
    assert(
      (await cdp(quickWs, `document.visibilityState`)) === 'visible',
      'Q4 空内容回车应保持小窗打开'
    )
    await cdp(quickWs, `window.island.quickCaptureHide(); 1`)
    console.log('[4] Q4 通过：空内容不保存、不收起')

    // —— Q5 设置页显示 ——
    await cdp(islandWs, `window.island.openSettings('shortcuts'); 1`)
    const settingsWs = await connect('settings.html')
    await waitFor(
      async () => (await cdp(settingsWs, `document.body?.innerText?.includes('快速记一条') ?? false`)) === true,
      'Q5 设置页出现快速记一条'
    )
    const shown = await cdp(settingsWs, `document.body?.innerText ?? ''`)
    assert(shown.includes('Ctrl + Alt + Space'), 'Q5 应显示默认组合 Ctrl + Alt + Space')
    console.log('[5] Q5 通过：设置页快捷键行与默认组合')

    console.log('E2E QUICK-CAPTURE PASS')
  } finally {
    restore()
    try {
      child.kill()
    } catch {
      /* ignore */
    }
  }
  process.exit(0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
