// 其它定时提醒 e2e（SPEC-habit-reminders）：CDP + 隔离数据目录
// 覆盖：新增/上限 3 条/改间隔/重置/移除、喝水不受影响、
//       窗内到点推进、窗外不推进、关到开重新计时、旧数据兼容、
//       喝水移除/加回（杯数保留、加回从此刻计时）。
// 真实通知点击无法脚本化（Notification 点击事件不在 DOM 里），只验证同一个 reset 路径。
import { spawn, USER_DATA } from './isolate-userdata.mjs'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const PORT = 9229
const FOCUS = join(USER_DATA, 'focus.json')
const EXE = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function dayKey(d = new Date()) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function writeFocus(data) {
  mkdirSync(USER_DATA, { recursive: true })
  writeFileSync(FOCUS, JSON.stringify(data, null, 2), 'utf8')
}

function readFocus() {
  return JSON.parse(readFileSync(FOCUS, 'utf8'))
}

function baseWater(overrides = {}) {
  return {
    enabled: false,
    intervalMin: 60,
    cups: 5,
    day: dayKey(),
    lastRemindedAt: null,
    ...overrides
  }
}

function reminder(overrides = {}) {
  return {
    id: 'r-test-1',
    name: '起身活动',
    intervalMin: 30,
    enabled: true,
    lastRemindedAt: Date.now() - 31 * 60_000,
    day: dayKey(),
    ...overrides
  }
}

async function connect(url) {
  const ws = new WebSocket(url)
  await new Promise((res, rej) => {
    ws.onopen = res
    ws.onerror = rej
  })
  let id = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const d = JSON.parse(e.data)
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d.result)
      pending.delete(d.id)
    }
  }
  const evaluate = (expression, awaitPromise = false) =>
    new Promise((resolve, reject) => {
      const mid = ++id
      const timer = setTimeout(() => {
        pending.delete(mid)
        reject(new Error(`evaluate 超时：${expression.slice(0, 60)}`))
      }, 15000)
      pending.set(mid, (r) => {
        clearTimeout(timer)
        resolve(r)
      })
      ws.send(
        JSON.stringify({
          id: mid,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise, returnByValue: true }
        })
      )
    })
  return { evaluate, close: () => ws.close() }
}

const val = (r) => r?.result?.value

async function waitPortClosed() {
  for (let i = 0; i < 30; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/json/list`)
      await sleep(100)
    } catch {
      return
    }
  }
}

async function launch(extraEnv = {}) {
  await waitPortClosed()
  const env = {
    ...process.env,
    ISLAND_FOCUS_TICK_MS: '200',
    ISLAND_NO_FOCUS_NOTIFY: '1',
    ISLAND_WATER_HOUR_OVERRIDE: '9',
    // 提醒窗与响铃由 scripts/e2e-alert.mjs 单独覆盖，这里关掉避免旧断言被窗口干扰
    ISLAND_NO_FOCUS_ALERT: '1',
    ISLAND_NO_FOCUS_SOUND: '1',
    ...extraEnv
  }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(EXE, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env,
    stdio: 'ignore'
  })
  let island = null
  for (let i = 0; i < 60; i++) {
    await sleep(300)
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      island = list.find((t) => t.type === 'page' && t.url.endsWith('index.html'))
      if (island) break
    } catch {
      /* 未就绪 */
    }
  }
  if (!island) {
    child.kill()
    throw new Error('CDP 未就绪')
  }
  if (child.exitCode !== null) throw new Error('应用提前退出（单实例锁或启动失败）')
  const c = await connect(island.webSocketDebuggerUrl)
  for (let i = 0; i < 50; i++) {
    if (val(await c.evaluate('!!window.island'))) break
    await sleep(100)
  }
  return { child, c }
}

async function stop(ctx) {
  try {
    ctx.c.close()
  } catch {
    /* 已断开 */
  }
  const exited = new Promise((r) => ctx.child.once('exit', r))
  ctx.child.kill()
  await Promise.race([exited, sleep(3000)])
  await waitPortClosed()
  await sleep(300)
}

const stateOf = async (c) =>
  JSON.parse(val(await c.evaluate('window.island.focusGetState().then(x=>JSON.stringify(x))', true)))

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

async function waitState(c, pred, label, timeoutMs = 15000) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < timeoutMs) {
    last = await stateOf(c)
    if (pred(last)) return last
    await sleep(200)
  }
  throw new Error(`等待状态超时：${label}（最后 ${JSON.stringify(last?.alerts)}）`)
}

async function main() {
  rmSync(FOCUS, { force: true })
  writeFocus({ session: null, water: baseWater(), reminders: [] })

  // A. 旧数据兼容 + 新增 + 上限
  let ctx = await launch()
  let st = await stateOf(ctx.c)
  assert(Array.isArray(st.reminders) && st.reminders.length === 0, 'A: 空提醒应为数组')
  assert(st.water.cups === 5, 'A: 旧喝水杯数丢失')
  assert(st.water.present === true, 'A: 旧数据缺 present 时应按仍在列表里')

  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderAdd('起身活动', 30).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(st.reminders.length === 1, 'A: 新增失败')
  const first = st.reminders[0]
  assert(first.name === '起身活动' && first.intervalMin === 30 && first.enabled === true, 'A: 字段不对')
  assert(first.kind === 'remind', `A: 缺省类型应为提醒型，实际 ${first.kind}`)
  assert(first.count === 0 && first.doneDay === null, 'A: 新提醒 count/doneDay 应为空')
  assert(Math.abs(first.lastRemindedAt - Date.now()) < 10_000, 'A: 新增未从此刻计时')
  assert(st.water.cups === 5, 'A: 新增提醒影响了喝水杯数')
  // 同名不允许重复加（含「喝水」）
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderAdd('起身活动', 45).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(st.reminders.length === 1, 'A: 同名提醒被重复添加')
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderAdd('喝水', 60).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(st.reminders.length === 1, 'A: 与「喝水」同名的提醒被添加')
  console.log('[A] 新增 + 旧数据兼容 + 同名去重: ok')

  await ctx.c.evaluate(`window.island.focusReminderAdd('护眼休息', 45)`, true)
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderAdd('吃药', 60, 'record').then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(
    st.reminders.find((r) => r.name === '吃药')?.kind === 'record',
    'B: 指定记录型没有生效'
  )
  assert(st.reminders.find((r) => r.name === '护眼休息')?.kind === 'remind', 'B: 预设应为提醒型')
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderAdd('第四条', 30).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(st.reminders.length === 3, `B: 上限应 3，实际 ${st.reminders.length}`)
  console.log('[B] 最多 3 条 + 添加类型可选（remind / record）: ok')

  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderUpdate('${first.id}', { intervalMin: 90 }).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(
    st.reminders.find((r) => r.id === first.id)?.intervalMin === 90,
    'C: 改间隔失败'
  )
  console.log('[C] 改间隔: ok')

  const beforeReset = st.reminders.find((r) => r.id === first.id).lastRemindedAt
  await sleep(1100)
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderReset('${first.id}').then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  const afterReset = st.reminders.find((r) => r.id === first.id).lastRemindedAt
  assert(afterReset > beforeReset, 'D: 重置没有推进时间')
  const resetFirst = st.reminders.find((r) => r.id === first.id)
  assert(resetFirst.doneDay === dayKey(), `D: 提醒型完成后应标当天完成，实际 ${resetFirst.doneDay}`)
  assert(resetFirst.count === 0, 'D: 提醒型不应计数')
  console.log('[D] 已完成/通知点击的重置路径（提醒型标当天完成）: ok')

  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderRemove('${first.id}').then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(st.reminders.length === 2, 'E: 移除失败')
  console.log('[E] 移除: ok')
  await stop(ctx)

  // F. 窗内（09:00）到点推进并写回
  const old = Date.now() - 31 * 60_000
  writeFocus({ session: null, water: baseWater(), reminders: [reminder({ lastRemindedAt: old })] })
  ctx = await launch()
  await sleep(1600)
  let file = readFocus()
  assert(file.reminders[0].lastRemindedAt > Date.now() - 10_000, 'F: 窗内没有到点提醒')
  assert(file.water.cups === 5, 'F: 提醒推进影响了喝水')
  await stop(ctx)
  console.log('[F] 09:00 窗内到点推进: ok')

  // G. 窗外（03:00）不推进
  writeFocus({ session: null, water: baseWater(), reminders: [reminder({ lastRemindedAt: old })] })
  ctx = await launch({ ISLAND_WATER_HOUR_OVERRIDE: '3' })
  await sleep(1600)
  file = readFocus()
  assert(file.reminders[0].lastRemindedAt === old, 'G: 窗外仍然推进了')
  await stop(ctx)
  console.log('[G] 03:00 窗外不提醒: ok')

  // H. 关到开重新计时
  writeFocus({
    session: null,
    water: baseWater(),
    reminders: [reminder({ enabled: false, lastRemindedAt: old })]
  })
  ctx = await launch()
  st = await stateOf(ctx.c)
  assert(st.reminders[0].lastRemindedAt === old, 'H: 关闭状态下不应改时间')
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderUpdate('r-test-1', { enabled: true }).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(
    st.reminders[0].lastRemindedAt > Date.now() - 10_000,
    'H: 从关到开没有重新计时'
  )
  console.log('[H] 关到开重新计时: ok')

  // I. 喝水可移除：只隐藏这一行，杯数与其它提醒保留
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusWaterSetPresent(false).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(st.water.present === false && st.water.enabled === false, 'I: 移除喝水失败')
  assert(st.water.cups === 5, 'I: 移除喝水丢了杯数')
  assert(st.reminders.length === 1, 'I: 移除喝水影响了其它提醒')
  assert(readFocus().water.present === false, 'I: present 没写回文件')
  console.log('[I] 移除喝水保留杯数: ok')

  // J. 从添加区加回：默认开启并从此刻计时，杯数还在
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusWaterSetPresent(true).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(st.water.present === true && st.water.enabled === true, 'J: 加回喝水失败')
  assert(st.water.cups === 5, 'J: 加回喝水丢了杯数')
  assert(Math.abs(st.water.lastRemindedAt - Date.now()) < 10_000, 'J: 加回没有从此刻计时')
  assert(readFocus().water.present === true, 'J: 加回状态没写回文件')
  await stop(ctx)
  console.log('[J] 加回喝水并从此刻计时: ok')

  // K. 提醒型当天已完成 → 到点检查跳过、不再提醒
  writeFocus({
    session: null,
    water: baseWater(),
    reminders: [reminder({ kind: 'remind', doneDay: dayKey(), lastRemindedAt: old })]
  })
  ctx = await launch()
  await sleep(1600)
  file = readFocus()
  assert(file.reminders[0].lastRemindedAt === old, 'K: 当天已完成的提醒型不应再计时 / 再弹')
  st = await stateOf(ctx.c)
  assert(st.alerts.length === 0, 'K: 当天已完成的提醒型不应入队')
  await stop(ctx)
  console.log('[K] 提醒型当天已完成不再弹: ok')

  // L. 跨天恢复：doneDay / count / lastRemindedAt 清空
  const yesterday = dayKey(new Date(Date.now() - 24 * 3600_000))
  writeFocus({
    session: null,
    water: baseWater(),
    reminders: [
      reminder({ id: 'r-remind', kind: 'remind', doneDay: yesterday, day: yesterday, lastRemindedAt: old }),
      reminder({
        id: 'r-record',
        name: '吃药',
        kind: 'record',
        count: 5,
        doneDay: yesterday,
        day: yesterday,
        lastRemindedAt: old
      })
    ]
  })
  ctx = await launch()
  st = await stateOf(ctx.c)
  const remindK = st.reminders.find((r) => r.id === 'r-remind')
  const recordK = st.reminders.find((r) => r.id === 'r-record')
  assert(remindK.doneDay === null, `L: 跨天应清掉提醒型 doneDay，实际 ${remindK.doneDay}`)
  assert(recordK.count === 0, `L: 跨天应清零记录型次数，实际 ${recordK.count}`)
  assert(recordK.doneDay === null, 'L: 记录型不应保留 doneDay')
  await sleep(1600)
  file = readFocus()
  assert(
    file.reminders.every((r) => r.lastRemindedAt > Date.now() - 10_000),
    'L: 跨天后应重新开始计时'
  )
  await stop(ctx)
  console.log('[L] 跨天恢复：完成标记与次数清零并重新计时: ok')

  // M. 记录型完成：count +1 并继续按间隔提醒（不标 doneDay）
  const oldM = Date.now() - 31 * 60_000
  writeFocus({
    session: null,
    water: baseWater(),
    reminders: [reminder({ id: 'r-rec', name: '吃药', kind: 'record', count: 0, lastRemindedAt: oldM })]
  })
  ctx = await launch()
  st = await waitState(ctx.c, (s) => s.alerts.length === 1, 'M 记录型到点入队')
  const alertM = st.alerts[0]
  assert(alertM.kind === 'reminder', `M: 类型不对 ${alertM.kind}`)
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderReset('r-rec').then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  const recM = st.reminders.find((r) => r.id === 'r-rec')
  assert(recM.count === 1, `M: 记录型完成应 count 1，实际 ${recM.count}`)
  assert(recM.doneDay === null, 'M: 记录型不应标 doneDay')
  assert(st.alerts.length === 0, 'M: 完成后应清掉待确认提醒')
  assert(readFocus().reminders[0].count === 1, 'M: count 没写回 focus.json')
  await stop(ctx)
  console.log('[M] 记录型完成 count +1 并继续计时: ok')

  console.log('e2e-reminders PASS')
}

main().catch((e) => {
  console.error('e2e-reminders FAIL:', e.message)
  process.exitCode = 1
})
