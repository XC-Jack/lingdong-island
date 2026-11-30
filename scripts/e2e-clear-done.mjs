// e2e-clear-done.mjs：SPEC-clear-completed-todos 验证
//
// 覆盖：
//   B1 有已完成项时，列表下方显示「清除已完成 N 条」（N = 已完成待办 + 今天已完成日程）
//   B2 第一次点击只进确认态（文案「确认清除？」），数据不变
//   B3 确认态失焦取消，文案恢复、数据仍不变
//   B4 确认态再点一次：已完成待办全删、今天已完成日程删除；今天未完成与昨天日程保留
//   B5 清完后列表 / 完成度 / 按钮显隐正确
//
// 用法：node scripts/e2e-clear-done.mjs（自动启动 electron，CDP 端口 9321）
// 注意：会临时改写隔离库里的 todos.json / schedule.json / prefs.json，结束时原样恢复。
import { spawn } from './isolate-userdata.mjs'
import { writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const CDP_PORT = 9321
const USER_DATA = join(process.env.APPDATA, 'lingdong-island')
const TODOS_JSON = join(USER_DATA, 'todos.json')
const SCHEDULE_JSON = join(USER_DATA, 'schedule.json')
const PREFS_JSON = join(USER_DATA, 'prefs.json')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 本地时区的 YYYY-MM-DD（不能用 toISOString，那是 UTC） */
function localDay(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const day0 = new Date()
const todayKey = localDay(day0)
const yesterdayKey = localDay(new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() - 1))

async function connect() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      const list = await r.json()
      const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools'))
      if (page) return page.webSocketDebuggerUrl
    } catch {
      /* 还没起 */
    }
    await sleep(500)
  }
  throw new Error('CDP 连不上')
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

function readTodos() {
  try {
    return JSON.parse(readFileSync(TODOS_JSON, 'utf8')).todos ?? []
  } catch {
    return []
  }
}
function readSchedule() {
  try {
    return JSON.parse(readFileSync(SCHEDULE_JSON, 'utf8')).items ?? []
  } catch {
    return []
  }
}

const buttonText = `document.querySelector('.todo-clear-done')?.textContent ?? null`

const main = async () => {
  // ---------- 备份并写入种子 ----------
  const backups = [TODOS_JSON, SCHEDULE_JSON, PREFS_JSON].map((f) => [
    f,
    existsSync(f) ? readFileSync(f, 'utf8') : null
  ])
  // 共用隔离库的 prefs 可能被其它 e2e 关掉待办页，先恢复默认六页
  for (const f of [TODOS_JSON, SCHEDULE_JSON, PREFS_JSON]) {
    if (existsSync(f)) unlinkSync(f)
  }

  writeFileSync(
    TODOS_JSON,
    JSON.stringify(
      {
        todos: [
          { id: 'cd-done-1', text: '已完成-买咖啡', done: true, createdAt: 1 },
          { id: 'cd-done-2', text: '已完成-回邮件', done: true, createdAt: 2 },
          { id: 'cd-open-1', text: '未完成-写方案', done: false, createdAt: 3 },
          { id: 'cd-open-2', text: '未完成-整理桌面', done: false, createdAt: 4 }
        ]
      },
      null,
      2
    ),
    'utf8'
  )
  writeFileSync(
    SCHEDULE_JSON,
    JSON.stringify(
      {
        items: [
          // reminded 置 true，避免测试期间弹系统提醒
          { id: 'cd-sched-done', text: '日程-已完成的会', day: todayKey, time: '09:00', done: true, reminded: true, createdAt: 5 },
          { id: 'cd-sched-open', text: '日程-未完成的会', day: todayKey, time: null, done: false, reminded: true, createdAt: 6 },
          // 昨天已完成的日程：不应被「清除已完成」删掉（只清今天）
          { id: 'cd-sched-yday-done', text: '昨天-已完成的会', day: yesterdayKey, time: null, done: true, reminded: true, createdAt: 7 }
        ]
      },
      null,
      2
    ),
    'utf8'
  )
  const scheduleBefore = readFileSync(SCHEDULE_JSON, 'utf8')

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
      console.log('[收尾] todos.json / schedule.json / prefs.json 已恢复')
    } catch (e) {
      console.error('[收尾] 恢复失败:', e.message)
    }
  }

  try {
    const wsUrl = await connect()
    await sleep(900)

    // 展开 → 进待办页
    await cdp(
      wsUrl,
      `(document.querySelector('.island').click(), setTimeout(()=>document.querySelector('.widget[data-page="0"]')?.click(), 150), 1); 1`
    )
    await sleep(700)
    const title = await cdp(wsUrl, `document.querySelector('.panel-title')?.textContent`)
    assert(title === '待办', 'B0 没进到待办页，标题 = ' + title)
    console.log('[0] 已进入待办页')

    // —— B1 按钮显隐与文案 ——
    const t1 = await cdp(wsUrl, buttonText)
    assert(t1 === '清除已完成 3 条', 'B1 按钮文案应为「清除已完成 3 条」，实际 ' + JSON.stringify(t1))
    const count1 = await cdp(wsUrl, `document.querySelector('.todo-stat .todo-count')?.textContent ?? ''`)
    assert(count1 === '3/6', 'B1 初始完成度应为 3/6（2 待办 + 1 今天日程），实际 ' + JSON.stringify(count1))
    console.log('[1] B1 通过：按钮 =', t1, '，完成度 =', count1)

    // —— B2 第一次点击只进确认态 ——
    // 真实鼠标点击会把焦点给按钮；element.click() 不会，这里手动 focus 才能测「失焦取消」
    await cdp(
      wsUrl,
      `(() => { const b = document.querySelector('.todo-clear-done'); b.focus(); b.click(); return 1 })()`
    )
    await sleep(250)
    const t2 = await cdp(wsUrl, buttonText)
    assert(t2 === '确认清除？', 'B2 第一次点击后应为「确认清除？」，实际 ' + JSON.stringify(t2))
    assert(readTodos().length === 4, 'B2 确认前不应删除待办，实际 ' + readTodos().length)
    assert(readFileSync(SCHEDULE_JSON, 'utf8') === scheduleBefore, 'B2 确认前不应改动日程')
    console.log('[2] B2 通过：进入确认态，数据未变')

    // —— B3 失焦取消 ——
    // 窗口在 CDP 下不一定有 OS 焦点，Chrome 对「页面未聚焦时的程序化 focus()」不派发 blur/focusout；
    // 这里直接派发 focusout（React 的 onBlur 就挂在这个冒泡事件上），验证取消逻辑本身。
    await cdp(
      wsUrl,
      `document.querySelector('.todo-clear-done').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); 1`
    )
    await sleep(250)
    const t3 = await cdp(wsUrl, buttonText)
    assert(t3 === '清除已完成 3 条', 'B3 失焦后文案应恢复，实际 ' + JSON.stringify(t3))
    assert(readTodos().length === 4, 'B3 取消后不应删除待办，实际 ' + readTodos().length)
    assert(readFileSync(SCHEDULE_JSON, 'utf8') === scheduleBefore, 'B3 取消后不应改动日程')
    console.log('[3] B3 通过：失焦取消，文案与数据均恢复')

    // —— B4 确认后真正清除 ——
    await cdp(wsUrl, `document.querySelector('.todo-clear-done').click(); 1`)
    await sleep(200)
    await cdp(wsUrl, `document.querySelector('.todo-clear-done').click(); 1`)
    await sleep(600)
    const after = readTodos()
    assert(after.length === 2, 'B4 清除后应剩 2 条未完成待办，实际 ' + JSON.stringify(after))
    assert(
      after.every((t) => t.done === false) && after.every((t) => t.text.startsWith('未完成')),
      'B4 清除后只应保留未完成待办: ' + JSON.stringify(after)
    )
    const schedAfter = readSchedule()
    assert(!schedAfter.some((i) => i.id === 'cd-sched-done'), 'B4 今天已完成的日程应被删除')
    assert(schedAfter.some((i) => i.id === 'cd-sched-open'), 'B4 今天未完成的日程应保留')
    assert(schedAfter.some((i) => i.id === 'cd-sched-yday-done'), 'B4 昨天已完成的日程应保留')
    assert(readFileSync(SCHEDULE_JSON, 'utf8') !== scheduleBefore, 'B4 schedule.json 应已更新')
    console.log('[4] B4 通过：已完成待办与今天已完成日程已删，其它日程保留')

    // —— B5 界面同步：按钮消失、列表与完成度正确 ——
    const t5 = await cdp(wsUrl, buttonText)
    assert(t5 === null, 'B5 清完后按钮应消失，实际 ' + JSON.stringify(t5))
    const texts = await cdp(
      wsUrl,
      `Array.from(document.querySelectorAll('.todo-panel .todo-item .todo-text')).map(e => e.textContent)`
    )
    assert(Array.isArray(texts), 'B5 列表取不到: ' + JSON.stringify(texts))
    assert(!texts.some((x) => x.startsWith('已完成-')), 'B5 已完成待办不应还在列表: ' + JSON.stringify(texts))
    assert(!texts.includes('日程-已完成的会'), 'B5 今天已完成的日程不应还在列表: ' + JSON.stringify(texts))
    assert(texts.includes('未完成-写方案') && texts.includes('未完成-整理桌面'), 'B5 未完成待办应保留: ' + JSON.stringify(texts))
    assert(texts.includes('日程-未完成的会'), 'B5 今天未完成的日程应保留: ' + JSON.stringify(texts))
    assert(texts.length === 3, 'B5 清完后列表应为 3 条，实际 ' + JSON.stringify(texts))
    const count5 = await cdp(wsUrl, `document.querySelector('.todo-stat .todo-count')?.textContent ?? ''`)
    assert(count5 === '0/3', 'B5 清完后完成度应为 0/3，实际 ' + JSON.stringify(count5))
    console.log('[5] B5 通过：按钮消失，列表 3 条、完成度 =', count5)

    console.log('E2E CLEAR-DONE PASS')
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
