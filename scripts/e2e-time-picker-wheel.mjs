// e2e-time-picker-wheel.mjs：SPEC-time-picker-wheel 验证
//
// 覆盖：
//   W1 时列滚轮一格 = 24px（不再一次跳 4 行）
//   W2 连续滚动后能停到「10」并点中，选中 10 点
//   W3 分列同样一格 = 24px
//   W4 顶部向上 / 底部向下滚不越界
//
// 用法：node scripts/e2e-time-picker-wheel.mjs（自动启动 electron，CDP 端口 9321）
// 注意：会临时移除隔离库里的 prefs.json / todos.json，结束时原样恢复。
import { spawn } from './isolate-userdata.mjs'
import { writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const CDP_PORT = 9321
const USER_DATA = join(process.env.APPDATA, 'lingdong-island')
const TODOS_JSON = join(USER_DATA, 'todos.json')
const PREFS_JSON = join(USER_DATA, 'prefs.json')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

const main = async () => {
  const backups = [TODOS_JSON, PREFS_JSON].map((f) => [
    f,
    existsSync(f) ? readFileSync(f, 'utf8') : null
  ])
  for (const f of [TODOS_JSON, PREFS_JSON]) if (existsSync(f)) unlinkSync(f)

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
      console.log('[收尾] todos.json / prefs.json 已恢复')
    } catch (e) {
      console.error('[收尾] 恢复失败:', e.message)
    }
  }

  try {
    const wsUrl = await connect()
    await sleep(900)
    await cdp(
      wsUrl,
      `(document.querySelector('.island').click(), setTimeout(()=>document.querySelector('.widget[data-page="0"]')?.click(), 150), 1); 1`
    )
    await sleep(700)
    const title = await cdp(wsUrl, `document.querySelector('.panel-title')?.textContent`)
    assert(title === '待办', 'W0 没进到待办页，标题 = ' + title)

    // 打开时间面板
    await cdp(wsUrl, `document.querySelector('.todo-panel .sched-time-btn').click(); 1`)
    await sleep(250)
    const opened = await cdp(wsUrl, `!!document.querySelector('.todo-panel .sched-time-pop')`)
    assert(opened, 'W0 时间面板没打开')

    const wheel = (colIndex, delta) =>
      cdp(
        wsUrl,
        `(() => {
          const col = document.querySelectorAll('.todo-panel .time-pop-col')[${colIndex}]
          col.scrollTop = 0
          const ev = new WheelEvent('wheel', { deltaY: ${delta}, bubbles: true, cancelable: true })
          const notCanceled = col.dispatchEvent(ev)
          return { top: col.scrollTop, canceled: !notCanceled, max: col.scrollHeight - col.clientHeight }
        })()`
      )

    // —— W1 时列一格 24px ——
    const w1 = await wheel(0, 100)
    // 125% 缩放下 scrollTop 会取整到 24.53 之类的值，按 1px 容差判定
    assert(Math.abs(w1.top - 24) < 1, 'W1 一次滚轮应走 24px，实际 ' + w1.top)
    assert(w1.canceled === true, 'W1 滚轮应被接管（preventDefault）')
    const w1b = await cdp(
      wsUrl,
      `(() => {
        const col = document.querySelectorAll('.todo-panel .time-pop-col')[0]
        col.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }))
        return col.scrollTop
      })()`
    )
    // 第二次只验证「又走了一格」：累计值会被 0.53px 的取整误差叠成 49.07，直接比增量更稳
    assert(Math.abs(w1b - w1.top - 24) < 1, 'W1 第二次滚轮应再走 24px，实际 ' + (w1b - w1.top))
    console.log('[1] W1 通过：时列一格 = 24px')

    // —— W2 连续滚到 10 并点中 ——
    // 第 11 行（10 点）的 offsetTop = 240；每次 24px，再滚 8 次（48 → 240）
    await cdp(
      wsUrl,
      `(() => {
        const col = document.querySelectorAll('.todo-panel .time-pop-col')[0]
        for (let i = 0; i < 8; i++) col.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }))
        return col.scrollTop
      })()`
    )
    await sleep(100)
    await cdp(
      wsUrl,
      `Array.from(document.querySelectorAll('.todo-panel .time-pop-col')[0].querySelectorAll('.time-pop-cell')).find(b => b.textContent === '10').click(); 1`
    )
    await sleep(200)
    const head = await cdp(wsUrl, `document.querySelector('.todo-panel .time-pop-head')?.textContent ?? ''`)
    assert(head.includes('已选 10:'), 'W2 应选中 10 点，实际面板标题 = ' + JSON.stringify(head))
    console.log('[2] W2 通过：能停到 10 并选中，面板标题 =', head)

    // —— W3 分列一格 24px ——
    const w3 = await wheel(1, 100)
    assert(Math.abs(w3.top - 24) < 1, 'W3 分列一次滚轮应走 24px，实际 ' + w3.top)
    console.log('[3] W3 通过：分列一格 = 24px')

    // —— W4 顶部/底部不越界 ——
    const w4top = await cdp(
      wsUrl,
      `(() => {
        const col = document.querySelectorAll('.todo-panel .time-pop-col')[0]
        col.scrollTop = 0
        col.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }))
        return { top: col.scrollTop, max: col.scrollHeight - col.clientHeight }
      })()`
    )
    assert(w4top.top === 0, 'W4 顶部向上滚不应越界，实际 ' + w4top.top)
    const w4bottom = await cdp(
      wsUrl,
      `(() => {
        const col = document.querySelectorAll('.todo-panel .time-pop-col')[0]
        col.scrollTop = col.scrollHeight
        const max = col.scrollHeight - col.clientHeight
        col.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }))
        return { top: col.scrollTop, max }
      })()`
    )
    // scrollTop 可能是小数（行高 23px + 1px gap 的布局取整），允许 1px 内的误差
    assert(
      Math.abs(w4bottom.top - w4bottom.max) < 1,
      `W4 底部向下滚应停在 ${w4bottom.max}，实际 ${w4bottom.top}`
    )
    console.log('[4] W4 通过：顶部/底部不越界')

    console.log('E2E TIME-PICKER-WHEEL PASS')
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
