// e2e-repeat-schedule.mjs：SPEC-repeat-schedule 验证
//
// 覆盖：
//   R1 每天重复：昨天的条目滚动到今天，done / reminded / lastRemindedAt 重置
//   R2 每周 / 每月：滚动到下一个匹配日；每月保留锚点几号
//   R3 结束日期：下一个匹配日超过结束日期 → repeat 变 none，不再前进
//   R4 旧数据（无 repeat 字段）：字段补 none/null，日期不动
//   R5 添加与编辑：合法/非法重复值、每月锚点、结束日期早于开始日
//   R6 清除已完成：重复日程保留，普通已完成日程删除
//   R7 界面：重复徽标、浮层四档、按天添加一条重复日程
//
// 用法：node scripts/e2e-repeat-schedule.mjs（自动启动 electron，CDP 端口 9321）
// 仅本脚本设 ISLAND_NO_SCHEDULE_NOTIFY=1（不真弹系统通知）。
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
const yesterdayKey = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
const weekAgoKey = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7))
// 上个月同一天（目标月没有这一天时取上个月最后一天），锚点保留今天的几号
const prevMonthLast = new Date(now.getFullYear(), now.getMonth(), 0)
const prevMonthDay = Math.min(now.getDate(), prevMonthLast.getDate())
const prevMonthKey = localDay(
  new Date(prevMonthLast.getFullYear(), prevMonthLast.getMonth(), prevMonthDay)
)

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

const seed = [
  // R1：每天重复，昨天完成过 → 今天应重置
  { id: 'rp-daily', text: '每天-跨天', day: yesterdayKey, time: null, done: true, reminded: true, lastRemindedAt: 111, repeat: 'daily', repeatUntil: null, repeatDay: null, createdAt: 1 },
  // R2：每周重复，7 天前 → 今天
  { id: 'rp-weekly', text: '每周-跨周', day: weekAgoKey, time: null, done: false, reminded: false, lastRemindedAt: null, repeat: 'weekly', repeatUntil: null, repeatDay: null, createdAt: 2 },
  // R2：每月重复，上个月同一天（锚点今天的几号）→ 今天
  { id: 'rp-monthly', text: '每月-跨月', day: prevMonthKey, time: null, done: false, reminded: false, lastRemindedAt: null, repeat: 'monthly', repeatUntil: null, repeatDay: now.getDate(), createdAt: 3 },
  // R3：结束日期已过 → 停止重复
  { id: 'rp-end', text: '每天-已结束', day: yesterdayKey, time: null, done: false, reminded: false, lastRemindedAt: null, repeat: 'daily', repeatUntil: yesterdayKey, repeatDay: null, createdAt: 4 },
  // R4：旧数据没有 repeat 字段
  { id: 'rp-legacy', text: '旧数据', day: yesterdayKey, time: null, done: false, reminded: false, lastRemindedAt: null, createdAt: 5 },
  // R6：今天已完成的重复日程，清除已完成时保留
  { id: 'rp-clear', text: '今天-重复', day: todayKey, time: null, done: true, reminded: false, lastRemindedAt: null, repeat: 'daily', repeatUntil: null, repeatDay: null, createdAt: 6 },
  // R6：今天已完成的普通日程，清除已完成时删除
  { id: 'rp-plain-done', text: '今天-普通', day: todayKey, time: null, done: true, reminded: false, lastRemindedAt: null, createdAt: 7 }
]

const main = async () => {
  const backups = [SCHEDULE_JSON, PREFS_JSON, TODOS_JSON].map((f) => [
    f,
    existsSync(f) ? readFileSync(f, 'utf8') : null
  ])
  for (const f of [SCHEDULE_JSON, PREFS_JSON, TODOS_JSON]) if (existsSync(f)) unlinkSync(f)

  writeFileSync(TODOS_JSON, JSON.stringify({ todos: [] }, null, 2), 'utf8')
  writeFileSync(PREFS_JSON, JSON.stringify({}, null, 2), 'utf8')
  writeFileSync(SCHEDULE_JSON, JSON.stringify({ items: seed }, null, 2), 'utf8')

  const exe = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  const env = { ...process.env, ISLAND_NO_SCHEDULE_NOTIFY: '1' }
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
    await sleep(800)
    // 触发一次列表读取，保证滚动已执行（启动后渲染层也会自己拉一次）
    await cdp(ws, `window.island.scheduleList().then(l => l.length)`)

    // —— R1 每天跨天 ——
    const daily = item('rp-daily')
    assert(daily.day === todayKey, 'R1 每天应滚到今天，实际 ' + daily.day)
    assert(daily.done === false, 'R1 done 应重置')
    assert(daily.reminded === false && daily.lastRemindedAt === null, 'R1 提醒状态应重置')
    console.log('[1] R1 通过：每天重复跨天并重置状态')

    // —— R2 每周 / 每月 ——
    const weekly = item('rp-weekly')
    const monthly = item('rp-monthly')
    assert(weekly.day === todayKey, 'R2 每周应滚到今天，实际 ' + weekly.day)
    assert(monthly.day === todayKey, 'R2 每月应滚到今天，实际 ' + monthly.day)
    assert(monthly.repeatDay === now.getDate(), 'R2 每月应保留锚点几号，实际 ' + monthly.repeatDay)
    console.log('[2] R2 通过：每周 / 每月滚动与锚点')

    // —— R3 结束日期 ——
    const ended = item('rp-end')
    assert(ended.repeat === 'none', 'R3 超过结束日期应停止重复，实际 ' + ended.repeat)
    assert(ended.day === yesterdayKey, 'R3 停止后日期不应再前进，实际 ' + ended.day)
    console.log('[3] R3 通过：结束日期后停止重复')

    // —— R4 旧数据 ——
    const legacy = item('rp-legacy')
    assert(legacy.repeat === 'none' && legacy.repeatUntil === null, 'R4 旧数据应回落 none/null')
    assert(legacy.day === yesterdayKey, 'R4 旧数据日期不应被滚动，实际 ' + legacy.day)
    console.log('[4] R4 通过：旧数据行为不变')

    // —— R5 添加 / 编辑 ——
    await cdp(
      ws,
      `window.island.scheduleAdd('接口-每天', '09:00', '${todayKey}', 'daily', null).then(l => l.length)`
    )
    await cdp(
      ws,
      `window.island.scheduleAdd('接口-非法', '09:00', '${todayKey}', 'foo', null).then(l => l.length)`
    )
    await cdp(
      ws,
      `window.island.scheduleAdd('接口-过期结束', '09:00', '${todayKey}', 'daily', '${yesterdayKey}').then(l => l.length)`
    )
    const addedDaily = readSchedule().find((i) => i.text === '接口-每天')
    const addedBad = readSchedule().find((i) => i.text === '接口-非法')
    const addedPastUntil = readSchedule().find((i) => i.text === '接口-过期结束')
    assert(addedDaily?.repeat === 'daily', 'R5 添加每天应保存 repeat=daily')
    assert(addedBad?.repeat === 'none', 'R5 非法重复值应回落 none，实际 ' + addedBad?.repeat)
    assert(addedPastUntil?.repeatUntil === null, 'R5 结束日期早于开始日应按不限处理')
    await cdp(ws, `window.island.scheduleEdit('${addedDaily.id}', { repeat: 'monthly' }).then(l => l.length)`)
    await sleep(200)
    const edited = item(addedDaily.id)
    assert(edited.repeat === 'monthly', 'R5 编辑应改为 monthly')
    assert(edited.repeatDay === now.getDate(), 'R5 改 monthly 应锚定当天几号，实际 ' + edited.repeatDay)
    console.log('[5] R5 通过：添加 / 编辑重复规则')

    // —— R6 清除已完成 ——
    await cdp(ws, `window.island.scheduleClearDoneDay('${todayKey}').then(l => l.length)`)
    await sleep(200)
    assert(item('rp-clear') !== undefined, 'R6 重复日程不应被清除已完成删掉')
    assert(item('rp-plain-done') === undefined, 'R6 普通已完成日程应被清除')
    console.log('[6] R6 通过：清除已完成跳过重复日程')

    // —— R7 界面 ——
    // 展开岛并切到待办页（收起态不渲染面板）
    await cdp(
      ws,
      `(document.querySelector('.island').click(), setTimeout(()=>document.querySelector('.widget[data-page="0"]')?.click(), 150), 1); 1`
    )
    await sleep(800)
    const badge = await cdp(
      ws,
      `[...document.querySelectorAll('.sched-repeat')].some(e => e.textContent === '每天')`
    )
    assert(badge === true, 'R7 列表应显示「每天」重复徽标')
    await cdp(ws, `document.querySelector('.todo-repeat-btn').click(); 1`)
    await sleep(300)
    const opts = await cdp(
      ws,
      `[...document.querySelectorAll('[data-repeat-opt]')].map(e => e.getAttribute('data-repeat-opt')).join(',')`
    )
    assert(opts === 'none,daily,weekly,monthly', 'R7 浮层应四档齐全，实际 ' + opts)
    await cdp(ws, `document.querySelector('[data-repeat-opt="daily"]').click(); 1`)
    await sleep(200)
    const pressed = await cdp(
      ws,
      `document.querySelector('[data-repeat-opt="daily"]').getAttribute('aria-pressed')`
    )
    assert(pressed === 'true', 'R7 点「每天」后应选中')
    // 输入文字并点加号，走完整界面路径添加一条每天重复的日程
    await cdp(
      ws,
      `(() => {
        const inp = document.querySelector('.todo-input')
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        set.call(inp, '界面-每天')
        inp.dispatchEvent(new Event('input', { bubbles: true }))
        document.querySelector('.todo-add-btn').click()
        return 1
      })()`
    )
    await sleep(500)
    const uiAdded = readSchedule().find((i) => i.text === '界面-每天')
    assert(uiAdded?.repeat === 'daily', 'R7 界面添加应保存 repeat=daily，实际 ' + JSON.stringify(uiAdded))
    assert(uiAdded?.day === todayKey, 'R7 界面添加应落在今天，实际 ' + uiAdded?.day)
    console.log('[7] R7 通过：重复徽标、四档浮层与界面添加')

    console.log('E2E REPEAT-SCHEDULE PASS')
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
