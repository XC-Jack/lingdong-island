// 闹钟式提醒 e2e（SPEC-focus-alarm-alert）：CDP + 隔离数据目录
// 覆盖：
//   A 其它提醒到点入队 → 弹出提醒窗（DOM 有标题/按钮）→ 点「已完成」→ 队列清空、重新计时、窗口隐藏
//   B 短间隔 1 / 5 分钟被白名单接受
//   C 喝水 + 其它提醒同时到点 → 同一个窗两条 → 点喝水「已完成」杯数 +1、只消掉喝水 → 停用其它提醒同步消掉提醒、窗口隐藏
//   D 专注自然结束 → 提醒窗「专注结束」+「知道了」→ 点掉后清空
//   E 每条提醒两个按钮：其它提醒点「重新计时」→ 重新计时并清空（SPEC-focus-alert-restart）
//   F 喝水点「重新计时」→ 杯数不变、重新计时
//   G 专注结束点「重新计时」→ 再开一轮同样时长的专注
import { spawn, USER_DATA } from './isolate-userdata.mjs'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const PORT = 9391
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
    present: true,
    enabled: false,
    intervalMin: 60,
    cups: 0,
    day: dayKey(),
    lastRemindedAt: null,
    ...overrides
  }
}

function reminder(overrides = {}) {
  return {
    id: 'r-alert-1',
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

async function launch() {
  await waitPortClosed()
  const env = {
    ...process.env,
    ISLAND_FOCUS_TICK_MS: '200',
    ISLAND_NO_FOCUS_NOTIFY: '1',
    ISLAND_NO_FOCUS_SOUND: '1',
    ISLAND_WATER_HOUR_OVERRIDE: '9'
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ISLAND_NO_FOCUS_ALERT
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
  JSON.parse(
    val(await c.evaluate('window.island.focusGetState().then(x=>JSON.stringify(x))', true))
  )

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

/** 连接提醒窗的 CDP target（alert.html） */
async function connectAlert() {
  let target = null
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      target = list.find((t) => t.type === 'page' && t.url.endsWith('alert.html'))
      if (target) break
    } catch {
      /* 未就绪 */
    }
  }
  if (!target) throw new Error('提醒窗未出现')
  const a = await connect(target.webSocketDebuggerUrl)
  for (let i = 0; i < 40; i++) {
    if (val(await a.evaluate("!!document.querySelector('[data-alert-window]')"))) break
    await sleep(100)
  }
  return a
}

async function waitAlertHidden(a, label) {
  for (let i = 0; i < 40; i++) {
    if (val(await a.evaluate("document.visibilityState === 'hidden'"))) return
    await sleep(150)
  }
  throw new Error(`${label}: 队列清空后提醒窗没有隐藏`)
}

async function main() {
  rmSync(FOCUS, { force: true })

  // ---------- A + B：其它提醒到点 → 提醒窗 → 点「已完成」 ----------
  writeFocus({ session: null, water: baseWater(), reminders: [reminder()] })
  let ctx = await launch()
  let st = await waitState(ctx.c, (s) => s.alerts.length === 1, 'A 其它提醒入队')
  let alert = st.alerts[0]
  assert(alert.kind === 'reminder', `A: 类型不对 ${alert.kind}`)
  assert(alert.title === '起身活动', `A: 标题不对 ${alert.title}`)
  assert(alert.actionLabel === '已完成', `A: 按钮文字不对 ${alert.actionLabel}`)
  const triggeredAt = readFocus().reminders[0].lastRemindedAt
  assert(triggeredAt > Date.now() - 15_000, 'A: 到点后 lastRemindedAt 没有推进')

  const a = await connectAlert()
  const domA = JSON.parse(
    val(
      await a.evaluate(
        `JSON.stringify({
          text: document.body.innerText,
          kind: document.querySelector('[data-alert-kind]')?.getAttribute('data-alert-kind'),
          button: document.querySelector('[data-alert-ack]')?.textContent,
          restart: document.querySelector('[data-alert-restart]')?.textContent
        })`
      )
    )
  )
  assert(domA.text.includes('起身活动'), `A: 提醒窗没有显示标题：${domA.text}`)
  assert(domA.kind === 'reminder', `A: 提醒窗 kind 不对：${domA.kind}`)
  assert(domA.button === '已完成', `A: 提醒窗按钮文字不对：${domA.button}`)
  assert(domA.restart === '重新计时', `A: 提醒窗缺少「重新计时」按钮：${domA.restart}`)
  console.log('[A] 其它提醒入队 + 提醒窗 DOM:', JSON.stringify({ title: alert.title, button: domA.button, restart: domA.restart }))

  await sleep(700)
  await a.evaluate("document.querySelector('[data-alert-ack]').click()")
  st = await waitState(ctx.c, (s) => s.alerts.length === 0, 'A 点完成后队列清空')
  const resetAt = st.reminders[0].lastRemindedAt
  assert(resetAt > triggeredAt, `A: 点完成后没有重新计时（${triggeredAt} → ${resetAt}）`)
  assert(st.reminders[0].doneDay === dayKey(), `A: 提醒型完成后应标当天完成，实际 ${st.reminders[0].doneDay}`)
  assert(readFocus().reminders[0].lastRemindedAt === resetAt, 'A: 重新计时没有写回 focus.json')
  assert(readFocus().reminders[0].doneDay === dayKey(), 'A: doneDay 没有写回 focus.json')
  await waitAlertHidden(a, 'A')
  console.log('[A] 点「已完成」后清空 + 标当天完成 + 窗口隐藏: ok')

  // B. 短间隔 1 / 5 分钟被接受
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderUpdate('r-alert-1', { intervalMin: 1 }).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(st.reminders[0].intervalMin === 1, 'B: 1 分钟间隔不被接受')
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderAdd('护眼休息', 5).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  const added = st.reminders.find((r) => r.name === '护眼休息')
  assert(added && added.intervalMin === 5, 'B: 5 分钟间隔不被接受')
  st = JSON.parse(
    val(await ctx.c.evaluate('window.island.focusSetWater(true, 5).then(x=>JSON.stringify(x))', true))
  )
  assert(st.water.intervalMin === 5 && st.water.enabled === true, 'B: 喝水 5 分钟间隔不被接受')
  await ctx.c.evaluate('window.island.focusSetWater(false, 60)', true)
  await a.close()
  await stop(ctx)
  console.log('[B] 1 / 5 分钟短间隔: ok')

  // ---------- C. 喝水 + 其它提醒同时到点 ----------
  const old = Date.now() - 31 * 60_000
  writeFocus({
    session: null,
    water: baseWater({ enabled: true, intervalMin: 30, cups: 3, lastRemindedAt: old }),
    reminders: [reminder({ id: 'r-alert-2', name: '护眼休息', lastRemindedAt: old })]
  })
  ctx = await launch()
  st = await waitState(ctx.c, (s) => s.alerts.length === 2, 'C 两条同时入队')
  assert(
    st.alerts.some((x) => x.kind === 'water') && st.alerts.some((x) => x.kind === 'reminder'),
    `C: 队列内容不对：${st.alerts.map((x) => x.kind).join(',')}`
  )
  alert = await connectAlert()
  const countA = val(await alert.evaluate("document.querySelectorAll('[data-alert-ack]').length"))
  assert(countA === 2, `C: 提醒窗应显示 2 个已完成按钮，实际 ${countA}`)
  const countR = val(await alert.evaluate("document.querySelectorAll('[data-alert-restart]').length"))
  assert(countR === 2, `C: 提醒窗应显示 2 个重新计时按钮，实际 ${countR}`)
  const waterTriggered = readFocus().water.lastRemindedAt
  assert(waterTriggered > old, 'C: 喝水到点没有推进计时')
  await sleep(700)
  await alert.evaluate(
    "document.querySelector('[data-alert-kind=\"water\"] [data-alert-ack]').click()"
  )
  st = await waitState(ctx.c, (s) => s.alerts.length === 1, 'C 点掉喝水后剩 1 条')
  assert(st.alerts[0].kind === 'reminder', 'C: 剩下的应该是其它提醒')
  assert(st.water.cups === 4, `C: 点喝水「已完成」杯数应 3→4，实际 ${st.water.cups}`)
  assert(st.water.lastRemindedAt > waterTriggered, 'C: 喝水没有重新计时')
  const stillVisible = val(await alert.evaluate("document.visibilityState === 'visible'"))
  assert(stillVisible, 'C: 还有 1 条没点掉时提醒窗不应隐藏')
  console.log('[C] 两条同时到点 + 点喝水已完成（杯数 +1）: ok')

  // 停用其它提醒：它的待确认提醒同步消掉、窗口隐藏
  st = JSON.parse(
    val(
      await ctx.c.evaluate(
        `window.island.focusReminderUpdate('r-alert-2', { enabled: false }).then(x=>JSON.stringify(x))`,
        true
      )
    )
  )
  assert(st.alerts.length === 0, 'C: 停用提醒后待确认提醒没有清掉')
  await waitAlertHidden(alert, 'C')
  await alert.close()
  await stop(ctx)
  console.log('[C] 停用提醒同步清掉待确认提醒 + 窗口隐藏: ok')

  // ---------- D. 专注自然结束 ----------
  const now = Date.now()
  writeFocus({
    session: {
      durationMin: 25,
      startedAt: now,
      // 给冷启动留足时间，太短会被 load() 当过期会话清掉
      endsAt: now + 8000,
      remainingMs: null
    },
    water: baseWater(),
    reminders: []
  })
  ctx = await launch()
  st = await waitState(
    ctx.c,
    (s) => s.session === null && s.alerts.length === 1,
    'D 专注结束入队',
    25000
  )
  alert = await connectAlert()
  const domD = JSON.parse(
    val(
      await alert.evaluate(
        `JSON.stringify({
          kind: document.querySelector('[data-alert-kind]')?.getAttribute('data-alert-kind'),
          text: document.body.innerText,
          button: document.querySelector('[data-alert-ack]')?.textContent
        })`
      )
    )
  )
  assert(domD.kind === 'focus', `D: 类型不对 ${domD.kind}`)
  assert(domD.text.includes('专注结束'), `D: 提醒窗没有显示「专注结束」：${domD.text}`)
  assert(domD.button === '知道了', `D: 按钮文字不对 ${domD.button}`)
  await alert.evaluate("document.querySelector('[data-alert-ack]').click()")
  st = await waitState(ctx.c, (s) => s.alerts.length === 0, 'D 点知道了后清空')
  assert(st.water.cups === 0, 'D: 点专注「知道了」不应影响喝水杯数')
  await waitAlertHidden(alert, 'D')
  await alert.close()
  await stop(ctx)
  console.log('[D] 专注结束提醒窗 + 点「知道了」清空: ok')

  // ---------- E. 其它提醒点「重新计时」 ----------
  writeFocus({ session: null, water: baseWater(), reminders: [reminder()] })
  ctx = await launch()
  st = await waitState(ctx.c, (s) => s.alerts.length === 1, 'E 其它提醒入队')
  const triggeredE = readFocus().reminders[0].lastRemindedAt
  assert(triggeredE > Date.now() - 15_000, 'E: 到点后 lastRemindedAt 没有推进')
  alert = await connectAlert()
  await sleep(700)
  await alert.evaluate("document.querySelector('[data-alert-restart]').click()")
  st = await waitState(ctx.c, (s) => s.alerts.length === 0, 'E 点重新计时后清空')
  const resetE = st.reminders[0].lastRemindedAt
  assert(resetE > triggeredE, `E: 点重新计时后没有重新计时（${triggeredE} → ${resetE}）`)
  assert(st.reminders[0].doneDay === null, `E: 点重新计时不应标当天完成，实际 ${st.reminders[0].doneDay}`)
  assert(readFocus().reminders[0].lastRemindedAt === resetE, 'E: 重新计时没有写回 focus.json')
  await waitAlertHidden(alert, 'E')
  await alert.close()
  await stop(ctx)
  console.log('[E] 其它提醒点「重新计时」清空 + 重新计时 + 窗口隐藏: ok')

  // ---------- F. 喝水点「重新计时」：杯数不变 ----------
  const oldF = Date.now() - 31 * 60_000
  writeFocus({
    session: null,
    water: baseWater({ enabled: true, intervalMin: 30, cups: 3, lastRemindedAt: oldF }),
    reminders: []
  })
  ctx = await launch()
  st = await waitState(ctx.c, (s) => s.alerts.length === 1, 'F 喝水入队')
  const waterTriggeredF = readFocus().water.lastRemindedAt
  assert(waterTriggeredF > oldF, 'F: 喝水到点没有推进计时')
  alert = await connectAlert()
  await sleep(700)
  await alert.evaluate(
    "document.querySelector('[data-alert-kind=\"water\"] [data-alert-restart]').click()"
  )
  st = await waitState(ctx.c, (s) => s.alerts.length === 0, 'F 点重新计时后清空')
  assert(st.water.cups === 3, `F: 点喝水「重新计时」不应加杯数，实际 ${st.water.cups}`)
  assert(st.water.lastRemindedAt > waterTriggeredF, 'F: 喝水点重新计时后没有重新计时')
  assert(readFocus().water.cups === 3, 'F: 杯数不应写回变化')
  await waitAlertHidden(alert, 'F')
  await alert.close()
  await stop(ctx)
  console.log('[F] 喝水点「重新计时」杯数不变（3）+ 重新计时 + 窗口隐藏: ok')

  // ---------- G. 专注结束点「重新计时」：再开一轮同长度专注 ----------
  const nowG = Date.now()
  writeFocus({
    session: {
      durationMin: 25,
      startedAt: nowG,
      endsAt: nowG + 8000,
      remainingMs: null
    },
    water: baseWater(),
    reminders: []
  })
  ctx = await launch()
  st = await waitState(
    ctx.c,
    (s) => s.session === null && s.alerts.length === 1,
    'G 专注结束入队',
    25000
  )
  alert = await connectAlert()
  await alert.evaluate(
    "document.querySelector('[data-alert-kind=\"focus\"] [data-alert-restart]').click()"
  )
  st = await waitState(
    ctx.c,
    (s) => s.alerts.length === 0 && s.session !== null,
    'G 点重新计时后新开会话'
  )
  assert(st.session.durationMin === 25, `G: 新会话时长不对 ${st.session.durationMin}`)
  assert(st.session.endsAt !== null, 'G: 新会话应在计时中')
  assert(st.remainingMs > 24 * 60_000, `G: 新会话剩余时间不对 ${st.remainingMs}`)
  assert(readFocus().session?.durationMin === 25, 'G: 新会话没有写回 focus.json')
  await waitAlertHidden(alert, 'G')
  await alert.close()
  await stop(ctx)
  console.log('[G] 专注结束点「重新计时」再开一轮 25 分钟专注: ok')

  // ---------- H. 记录型其它提醒：主按钮「已完成」计数 +1 ----------
  writeFocus({
    session: null,
    water: baseWater(),
    reminders: [reminder({ id: 'r-rec-1', name: '吃药', kind: 'record', count: 0 })]
  })
  ctx = await launch()
  st = await waitState(ctx.c, (s) => s.alerts.length === 1, 'H 记录型提醒入队')
  alert = await connectAlert()
  await sleep(700)
  await alert.evaluate("document.querySelector('[data-alert-kind=\"reminder\"] [data-alert-ack]').click()")
  st = await waitState(ctx.c, (s) => s.alerts.length === 0, 'H 点完成后清空')
  const recH = st.reminders.find((r) => r.id === 'r-rec-1')
  assert(recH.count === 1, `H: 记录型点「已完成」应 count 0→1，实际 ${recH.count}`)
  assert(recH.doneDay === null, 'H: 记录型不应标当天完成')
  assert(readFocus().reminders[0].count === 1, 'H: count 没写回 focus.json')
  await waitAlertHidden(alert, 'H')
  await alert.close()
  await stop(ctx)
  console.log('[H] 记录型提醒点「已完成」count +1 并继续计时: ok')

  console.log('e2e-alert PASS')
}

main().catch((e) => {
  console.error('e2e-alert FAIL:', e.message)
  process.exitCode = 1
})
