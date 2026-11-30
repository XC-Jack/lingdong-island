// e2e-schedule-remind.mjs：SPEC-schedule-repeat-remind 验证
//
// 覆盖：
//   R1 非法偏好 7 回落 10（prefsGet 归一化）
//   R2 到点未提醒 → 首次提醒，lastRemindedAt 写入
//   R3 已提醒且超过间隔（11 分钟 > 10）→ 补提醒，lastRemindedAt 更新
//   R4 已完成 / 未来时间 → 不提醒，字段不变
//   R5 设置卡片点「每 5 分钟」/「不重复」写 prefs.json 并选中
//   R6 改日期后 reminded / lastRemindedAt 重置
//
// 用法：node scripts/e2e-schedule-remind.mjs（自动启动 electron，CDP 端口 9321）
// 仅本脚本设 ISLAND_SCHEDULE_TICK_MS=400（提醒检查缩到 0.4 秒）与
// ISLAND_NO_SCHEDULE_NOTIFY=1（不真弹系统通知），两条都是 e2e 隔离口。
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
const now = new Date()
const todayKey = localDay(now)
const tomorrowKey = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
const startMs = Date.now()
const OLD = Date.now() - 11 * 60_000

async function connect(urlPart = '') {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      const list = await r.json()
      const page = list.find(
        (t) =>
          t.type === 'page' &&
          !t.url.startsWith('devtools') &&
          (urlPart === '' ? !t.url.includes('settings.html') : t.url.includes(urlPart))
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
const item = (id) => readSchedule().find((i) => i.id === id)
const readPrefs = () => JSON.parse(readFileSync(PREFS_JSON, 'utf8'))

const main = async () => {
  const backups = [SCHEDULE_JSON, PREFS_JSON, TODOS_JSON].map((f) => [
    f,
    existsSync(f) ? readFileSync(f, 'utf8') : null
  ])
  for (const f of [SCHEDULE_JSON, PREFS_JSON, TODOS_JSON]) if (existsSync(f)) unlinkSync(f)

  writeFileSync(TODOS_JSON, JSON.stringify({ todos: [] }, null, 2), 'utf8')
  // 非法档位 7：load() 不认，prefsGet 应返回默认 10
  writeFileSync(PREFS_JSON, JSON.stringify({ scheduleRemindEvery: 7 }, null, 2), 'utf8')
  writeFileSync(
    SCHEDULE_JSON,
    JSON.stringify(
      {
        items: [
          // 到点未提醒：应首次提醒并写 lastRemindedAt
          { id: 'rm-first', text: '首次-未提醒', day: todayKey, time: '00:00', done: false, reminded: false, lastRemindedAt: null, createdAt: 1 },
          // 已提醒 11 分钟前（间隔 10）：应补提醒
          { id: 'rm-repeat', text: '补提醒-超间隔', day: todayKey, time: '00:00', done: false, reminded: true, lastRemindedAt: OLD, createdAt: 2 },
          // 已完成：不提醒
          { id: 'rm-done', text: '已完成-不提醒', day: todayKey, time: '00:00', done: true, reminded: true, lastRemindedAt: OLD, createdAt: 3 },
          // 未来时间：不提醒
          { id: 'rm-future', text: '未来-不提醒', day: todayKey, time: '23:59', done: false, reminded: true, lastRemindedAt: OLD, createdAt: 4 }
        ]
      },
      null,
      2
    ),
    'utf8'
  )

  const exe = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  const env = { ...process.env, ISLAND_SCHEDULE_TICK_MS: '400', ISLAND_NO_SCHEDULE_NOTIFY: '1' }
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
    const ws = await connect()
    await sleep(2200) // 至少跑过两拍 400ms 的提醒检查

    // —— R1 非法档位回落 10 ——
    const prefs = await cdp(ws, `window.island.prefsGet()`)
    assert(prefs?.scheduleRemindEvery === 10, 'R1 非法档位应回落 10，实际 ' + JSON.stringify(prefs?.scheduleRemindEvery))
    console.log('[1] R1 通过：非法 7 回落 10')

    // —— R2/R3/R4 提醒计时 ——
    const first = item('rm-first')
    const repeat = item('rm-repeat')
    const done = item('rm-done')
    const future = item('rm-future')
    assert(first.reminded === true && first.lastRemindedAt >= startMs, 'R2 首次提醒应写入 lastRemindedAt: ' + JSON.stringify(first))
    assert(repeat.lastRemindedAt >= startMs, 'R3 超过间隔应补提醒并更新时间: ' + JSON.stringify(repeat))
    assert(done.lastRemindedAt === OLD && done.reminded === true, 'R4 已完成不应改字段: ' + JSON.stringify(done))
    assert(future.lastRemindedAt === OLD && future.reminded === true, 'R4 未来时间不应改字段: ' + JSON.stringify(future))
    console.log('[2] R2/R3/R4 通过：首次 / 补提醒 / 已完成与未来不提醒')

    // —— R5 设置卡片写偏好 ——
    await cdp(ws, `window.island.openSettings('general'); 1`)
    const sWs = await connect('settings.html')
    // 目标出现 ≠ React 挂载完成，轮询等卡片出现（固定 sleep 在慢机上会踩空）
    let hasCard = false
    for (let i = 0; i < 20 && !hasCard; i++) {
      hasCard = (await cdp(sWs, `!!document.querySelector('[data-remind-every="5"]')`)) === true
      if (!hasCard) await sleep(250)
    }
    assert(hasCard === true, 'R5 设置页没找到「日程提醒」卡片')
    await cdp(sWs, `document.querySelector('[data-remind-every="5"]').click(); 1`)
    await sleep(500)
    assert(readPrefs().scheduleRemindEvery === 5, 'R5 点「每 5 分钟」应写 5，实际 ' + JSON.stringify(readPrefs().scheduleRemindEvery))
    const pressed5 = await cdp(
      sWs,
      `document.querySelector('[data-remind-every="5"]').getAttribute('aria-pressed')`
    )
    assert(pressed5 === 'true', 'R5「每 5 分钟」应选中，实际 ' + pressed5)
    await cdp(sWs, `document.querySelector('[data-remind-every="0"]').click(); 1`)
    await sleep(500)
    assert(readPrefs().scheduleRemindEvery === 0, 'R5 点「不重复」应写 0，实际 ' + JSON.stringify(readPrefs().scheduleRemindEvery))
    console.log('[3] R5 通过：设置卡片写偏好并选中')

    // —— R6 改日期重置提醒状态 ——
    await cdp(ws, `window.island.scheduleEdit('rm-first', { day: '${tomorrowKey}' }).then(l => l.length)`)
    await sleep(300)
    const moved = item('rm-first')
    assert(moved.day === tomorrowKey, 'R6 日期应改为明天，实际 ' + moved.day)
    assert(moved.reminded === false, 'R6 改日期后 reminded 应重置')
    assert(moved.lastRemindedAt === null, 'R6 改日期后 lastRemindedAt 应清空')
    console.log('[4] R6 通过：改日期重置提醒状态')

    console.log('E2E SCHEDULE-REMIND PASS')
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
