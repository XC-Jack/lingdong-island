// 专注·喝水 e2e（SPEC-focus-water）：CDP 驱动真实窗口 + 主进程 IPC
// 覆盖：设置分区渲染、开始/暂停/继续/放弃、喝水开关/间隔/记一杯、重启前状态落盘在内存里一致
import { spawn, USER_DATA } from './isolate-userdata.mjs'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const PORT = 9227
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function connect(url) {
  const ws = new WebSocket(url)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let id = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const d = JSON.parse(e.data)
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result); pending.delete(d.id) }
  }
  const evaluate = (expression, awaitPromise = false) => new Promise((resolve) => {
    const mid = ++id
    pending.set(mid, resolve)
    ws.send(JSON.stringify({ id: mid, method: 'Runtime.evaluate', params: { expression, awaitPromise, returnByValue: true } }))
  })
  return { evaluate, close: () => ws.close() }
}

const val = (r) => r?.result?.value
const focusState = async (c) =>
  JSON.parse(val(await c.evaluate('window.island.focusGetState().then(x=>JSON.stringify(x))', true)))

async function main() {
  // 隔离目录跨脚本复用：先清掉 focus.json，杯数与会话都从干净状态开始（否则 99 杯用例
  // 会让下一轮的「记一杯 +1」断言失败）
  rmSync(join(USER_DATA, 'focus.json'), { force: true })
  const exe = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  const env = {
    ...process.env,
    ISLAND_FOCUS_TICK_MS: '200',
    ISLAND_NO_FOCUS_NOTIFY: '1',
    // 本脚本不测闹钟式提醒窗（SPEC-focus-alarm-alert），关掉弹窗与响铃避免干扰
    ISLAND_NO_FOCUS_ALERT: '1',
    ISLAND_NO_FOCUS_SOUND: '1'
  }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(exe, ['.', `--remote-debugging-port=${PORT}`], { cwd: ROOT, env, stdio: 'ignore' })

  try {
    let island = null
    for (let i = 0; i < 40; i++) {
      await sleep(500)
      try {
        const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
        island = list.find((t) => t.type === 'page' && t.url.endsWith('index.html'))
        if (island) break
      } catch { /* 未就绪 */ }
    }
    if (!island) throw new Error('CDP 未就绪')
    const c = await connect(island.webSocketDebuggerUrl)
    const waitForOn = async (conn, expr, label, timeoutMs = 15000) => {
      const t0 = Date.now()
      let last
      while (Date.now() - t0 < timeoutMs) {
        last = val(await conn.evaluate(expr))
        if (last) return last
        await sleep(200)
      }
      throw new Error(`等到超时：${label}（最后 ${JSON.stringify(last)}）`)
    }
    const waitFor = (expr, label, ms) => waitForOn(c, expr, label, ms)

    await waitFor('!!window.island', 'preload 就绪')
    // 隔离目录跨脚本复用：先清掉上一轮可能残留的会话/喝水开关，保证可重复运行
    await c.evaluate('window.island.focusCancel()', true)
    await c.evaluate('window.island.focusSetWater(false, 60)', true)

    // [1] 打开设置并检查专注分区渲染
    await c.evaluate("window.island.openSettings('focus')")
    let settings = null
    for (let i = 0; i < 30; i++) {
      await sleep(300)
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      settings = list.find((t) => t.url.endsWith('settings.html'))
      if (settings) break
    }
    if (!settings) throw new Error('设置窗口未打开')
    const s = await connect(settings.webSocketDebuggerUrl)
    // 设置窗口创建与分区推送有竞态（主进程 did-finish-load 时渲染层监听可能还没注册）：
    // 没落在专注分区就点一次左导航，e2e 不依赖这个时序。
    await sleep(600)
    if (!val(await s.evaluate("!!document.querySelector('[data-focus-start]')"))) {
      await s.evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='专注·喝水')?.click()")
    }
    await waitForOn(s, '!!document.querySelector(\'[data-focus-start="25"]\')', '专注分区渲染')
    const rendered = val(await s.evaluate(
      "JSON.stringify({placeholder: document.body.innerText.includes('还没开始做'), starts: document.querySelectorAll('[data-focus-start]').length, water: !!document.querySelector('[data-water-switch]')})"
    ))
    console.log('[1] 专注分区:', rendered)
    if (JSON.parse(rendered).placeholder || JSON.parse(rendered).starts !== 3) throw new Error('专注分区渲染不对')

    // [2] 开始 → 暂停 → 继续 → 放弃
    await s.evaluate("document.querySelector('[data-focus-start=\"25\"]').click()")
    await waitForOn(s, "!!document.querySelector('[data-focus-clock]')", '倒计时出现')
    const t1 = val(await s.evaluate("document.querySelector('[data-focus-clock]').textContent"))
    await sleep(2500)
    const t2 = val(await s.evaluate("document.querySelector('[data-focus-clock]').textContent"))
    console.log('[2] 倒计时:', t1, '→', t2)
    if (t1 === t2) throw new Error('倒计时没有走')

    await s.evaluate("document.querySelector('[data-focus-pause]').click()")
    await waitForOn(s, "!!document.querySelector('[data-focus-resume]')", '暂停按钮切换')
    const p1 = val(await s.evaluate("document.querySelector('[data-focus-clock]').textContent"))
    await sleep(1200)
    const p2 = val(await s.evaluate("document.querySelector('[data-focus-clock]').textContent"))
    console.log('[3] 暂停:', p1, p2)
    if (p1 !== p2) throw new Error('暂停后剩余时间还在变')

    await s.evaluate("document.querySelector('[data-focus-resume]').click()")
    await sleep(600)
    const resumed = await focusState(c)
    if (!resumed.session || resumed.session.endsAt === null) throw new Error('继续后没有恢复 endsAt')
    // 继续后必须真的接着递减，不能只证明 endsAt 被恢复了
    await sleep(1500)
    const resumedLater = await focusState(c)
    if (!(resumedLater.remainingMs < resumed.remainingMs)) {
      throw new Error(`继续后剩余时间没有递减：${resumed.remainingMs} → ${resumedLater.remainingMs}`)
    }
    console.log('[4] 继续:', JSON.stringify({ left: resumed.remainingMs, later: resumedLater.remainingMs }))

    await s.evaluate("document.querySelector('[data-focus-cancel]').click()")
    await waitForOn(s, "!!document.querySelector('[data-focus-start=\"45\"]')", '放弃后回到开始态')
    const cancelled = await focusState(c)
    if (cancelled.session !== null) throw new Error('放弃后会话还在')
    console.log('[5] 放弃: ok')

    // [3] 喝水：打开、改间隔、记一杯
    await s.evaluate("document.querySelector('[data-water-switch]').click()")
    await sleep(300)
    // 间隔是步进器（‹ 60 分钟 ›）：点「‹」降到白名单最小值 30
    for (let i = 0; i < 5; i++) {
      if ((await focusState(c)).water.intervalMin === 30) break
      await s.evaluate("document.querySelector('[data-interval-prev=\"water\"]')?.click()")
      await sleep(200)
    }
    // 杯数是当天累计的，不能断言「>=1」——隔离目录跨脚本复用，上一轮的杯子会掩盖本轮失败
    const beforeDrink = await focusState(c)
    await s.evaluate("document.querySelector('[data-water-drink]').click()")
    await sleep(400)
    const water = await focusState(c)
    const cups = val(await s.evaluate("document.querySelector('[data-water-cups]').textContent"))
    const expectedCups = Math.min(99, beforeDrink.water.cups + 1)
    console.log('[6] 喝水:', JSON.stringify({ enabled: water.water.enabled, interval: water.water.intervalMin, before: beforeDrink.water.cups, cups }))
    if (!water.water.enabled || water.water.intervalMin !== 30) throw new Error('喝水开关/间隔不对')
    if (water.water.cups !== expectedCups || Number(cups) !== expectedCups) {
      throw new Error(`记一杯没有 +1：${beforeDrink.water.cups} → ${water.water.cups}，界面 ${cups}`)
    }

    // [7] 杯数上限 99：继续记到上限后不再增加
    const capped = JSON.parse(
      val(await c.evaluate(`(async()=>{
        for (let i = 0; i < 120; i++) await window.island.focusDrink()
        const atCap = (await window.island.focusGetState()).water.cups
        const again = (await window.island.focusDrink()).water.cups
        return JSON.stringify({ atCap, again })
      })()`, true))
    )
    console.log('[7] 99 杯上限:', JSON.stringify(capped))
    if (capped.atCap !== 99 || capped.again !== 99) throw new Error(`杯数上限不对：${JSON.stringify(capped)}`)

    // 收尾：关掉提醒，避免隔离目录里留下开启状态影响下次
    await c.evaluate("window.island.focusSetWater(false, 60)")
    s.close()
    c.close()
    console.log('e2e-focus PASS')
  } finally {
    child.kill()
  }
}

main().catch((e) => {
  console.error('e2e-focus FAIL:', e.message)
  process.exitCode = 1
})
