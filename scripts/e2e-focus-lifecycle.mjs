// 专注·喝水生命周期 e2e（SPEC-focus-water）：CDP + 隔离数据目录
// 覆盖独立验收未复跑的分支：
//   A/B 重启后未结束会话接着走、endsAt 不变
//   C   过期会话启动时清掉，且写回 focus.json
//   D   08:00–22:00 窗外不提醒（ISLAND_WATER_HOUR_OVERRIDE 固定小时）
//   E   窗外内到点提醒并把 lastRemindedAt 推到现在
//   F   重新打开喝水提醒从此刻重新计时
//   G   专注自然结束弹真实 Windows 通知（notifyList 可读到「专注结束」）
import { spawn, USER_DATA } from './isolate-userdata.mjs'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const PORT = 9228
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
    intervalMin: 30,
    cups: 0,
    day: dayKey(),
    lastRemindedAt: null,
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
      // 防止连到正在退出的旧实例：消息丢了就永远等不到；15 秒超时直接失败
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

async function launch(extraEnv = {}) {
  await waitPortClosed()
  const env = {
    ...process.env,
    ISLAND_FOCUS_TICK_MS: '200',
    ISLAND_NO_FOCUS_NOTIFY: '1',
    // 提醒窗与响铃由 scripts/e2e-alert.mjs 单独覆盖，这里关掉避免抢焦点
    ISLAND_NO_FOCUS_ALERT: '1',
    ISLAND_NO_FOCUS_SOUND: '1',
    ...extraEnv
  }
  if (extraEnv.ISLAND_NO_FOCUS_NOTIFY === null) delete env.ISLAND_NO_FOCUS_NOTIFY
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

/** 等调试端口彻底关掉，避免下一次 launch 抓到上一个实例的残留 target */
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

async function main() {
  rmSync(FOCUS, { force: true })

  // A. 开始 45 分钟后直接杀进程
  let ctx = await launch()
  await ctx.c.evaluate('window.island.focusStart(45)', true)
  const started = await stateOf(ctx.c)
  if (!started.session || started.session.endsAt === null) throw new Error('A: 会话未开始')
  for (let i = 0; i < 30 && !readFocus().session; i++) await sleep(100)
  const fileA = readFocus()
  if (!fileA.session || typeof fileA.session.endsAt !== 'number') throw new Error('A: 未落盘')
  await stop(ctx)
  console.log('[A] 开始并落盘:', JSON.stringify({ endsAt: fileA.session.endsAt }))

  // B. 重启后会话还在，剩余时间继续减少
  ctx = await launch()
  const resumed = await stateOf(ctx.c)
  if (!resumed.session || resumed.session.endsAt !== fileA.session.endsAt) {
    throw new Error(`B: 重启后会丢失或 endsAt 变化：${JSON.stringify(resumed.session)}`)
  }
  if (!(resumed.remainingMs < started.remainingMs)) {
    throw new Error(`B: 重启后剩余时间没有减少：${started.remainingMs} → ${resumed.remainingMs}`)
  }
  await sleep(1200)
  const resumedLater = await stateOf(ctx.c)
  if (!(resumedLater.remainingMs < resumed.remainingMs)) throw new Error('B: 重启后没有继续走')
  await stop(ctx)
  console.log('[B] 重启续走:', JSON.stringify({ left: resumed.remainingMs, later: resumedLater.remainingMs }))

  // C. 过期会话启动时清掉，并写回文件
  const nowC = Date.now()
  writeFocus({
    session: { durationMin: 25, startedAt: nowC - 3600_000, endsAt: nowC - 60_000, remainingMs: null },
    water: baseWater()
  })
  ctx = await launch()
  const expired = await stateOf(ctx.c)
  if (expired.session !== null) throw new Error('C: 过期会话没有清掉')
  await sleep(400)
  if (readFocus().session !== null) throw new Error('C: 过期会话仍留在 focus.json')
  await stop(ctx)
  console.log('[C] 过期清除并写回: ok')

  // D. 窗外（03:00）不提醒：lastRemindedAt 不被推进
  const oldRemind = Date.now() - 31 * 60_000
  writeFocus({ session: null, water: baseWater({ enabled: true, lastRemindedAt: oldRemind }) })
  ctx = await launch({ ISLAND_WATER_HOUR_OVERRIDE: '3' })
  await sleep(1500)
  const fileD = readFocus()
  if (fileD.water.lastRemindedAt !== oldRemind) {
    throw new Error(`D: 窗外仍然提醒了：${oldRemind} → ${fileD.water.lastRemindedAt}`)
  }
  await stop(ctx)
  console.log('[D] 03:00 窗外不提醒: ok')

  // E. 窗内（09:00）到点提醒：lastRemindedAt 被推到刚才
  writeFocus({ session: null, water: baseWater({ enabled: true, lastRemindedAt: oldRemind }) })
  ctx = await launch({ ISLAND_WATER_HOUR_OVERRIDE: '9' })
  await sleep(1500)
  const fileE = readFocus()
  if (!(fileE.water.lastRemindedAt > Date.now() - 10_000)) {
    throw new Error(`E: 窗内没有提醒：lastRemindedAt=${fileE.water.lastRemindedAt}`)
  }
  await stop(ctx)
  console.log('[E] 09:00 窗内提醒: ok')

  // F. 重新打开提醒：从此刻重新计时，而不是沿用两小时前的 lastRemindedAt
  writeFocus({
    session: null,
    water: baseWater({ enabled: false, lastRemindedAt: Date.now() - 2 * 3600_000 })
  })
  ctx = await launch({ ISLAND_WATER_HOUR_OVERRIDE: '9' })
  const enabled = JSON.parse(
    val(await ctx.c.evaluate('window.island.focusSetWater(true, 30).then(x=>JSON.stringify(x))', true))
  )
  if (!(enabled.water.lastRemindedAt > Date.now() - 10_000)) {
    throw new Error(`F: 重开提醒没有重新计时：${enabled.water.lastRemindedAt}`)
  }
  await stop(ctx)
  console.log('[F] 重开提醒重新计时: ok')

  // G. 自然结束弹真实通知（不设 ISLAND_NO_FOCUS_NOTIFY）
  // Windows 通知库会保留上一轮同名通知，先快照已有 id，只认本轮新出现的
  const snapAt = Date.now()
  writeFocus({
    session: { durationMin: 25, startedAt: snapAt, endsAt: snapAt + 45 * 60_000, remainingMs: null },
    water: baseWater()
  })
  ctx = await launch()
  const snapshot = JSON.parse(
    val(await ctx.c.evaluate('window.island.notifyRefresh().then(()=>window.island.notifyList()).then(x=>JSON.stringify(x))', true))
  )
  const seenIds = new Set(
    (snapshot.items || []).filter((it) => String(it.title).includes('专注结束')).map((it) => Number(it.id))
  )
  await stop(ctx)

  const nowG = Date.now()
  writeFocus({
    session: {
      durationMin: 25,
      startedAt: nowG,
      // 10 秒：冷启动超过结束时间会被 load() 当过期会话清掉，窗口太短会让 G 随机失败
      endsAt: nowG + 10_000,
      remainingMs: null
    },
    water: baseWater()
  })
  ctx = await launch({ ISLAND_NO_FOCUS_NOTIFY: null })
  let notified = null
  let ended = false
  for (let i = 0; i < 60; i++) {
    const list = JSON.parse(
      val(await ctx.c.evaluate('window.island.notifyRefresh().then(()=>window.island.notifyList()).then(x=>JSON.stringify(x))', true))
    )
    notified = (list.items || []).find(
      (it) => String(it.title).includes('专注结束') && !seenIds.has(Number(it.id))
    )
    if (!ended) {
      const st = await stateOf(ctx.c)
      ended = st.session === null
    }
    if (notified && ended) break
    await sleep(400)
  }
  if (!ended) throw new Error('G: 到点后会话没有清空')
  if (!notified) throw new Error('G: 没有读到本轮新的「专注结束」通知')
  await stop(ctx)
  console.log('[G] 真实通知:', JSON.stringify({ title: notified.title, body: notified.body, id: notified.id }))

  console.log('e2e-focus-lifecycle PASS')
}

main().catch((e) => {
  console.error('e2e-focus-lifecycle FAIL:', e.message)
  process.exitCode = 1
})
