// e2e-notify-filter.mjs：通知总开关（原 SPEC-notify-filter，2026-11-30 按预览反馈改成全局开关）
//
// 覆盖：
//   N1 默认开着：notify:list.enabled=true
//   N2 设置 → 常规 → 第一行是「通知」开关（在开机自启上面），没有解释段落/副标题
//   N3 关掉后 notify:list / notify:refresh 都 enabled=false、items 为空、unread=0
//   N4 再打开恢复；偏好落盘 prefs.json.notifyInIsland
//
// 用法：node scripts/e2e-notify-filter.mjs（自动启动 electron，CDP 端口 9321）
// 会临时改写隔离库里的 prefs.json / todos.json / schedule.json，结束时恢复。
import { spawn } from './isolate-userdata.mjs'
import { writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const CDP_PORT = 9321
const USER_DATA = join(process.env.APPDATA, 'lingdong-island')
const PREFS_JSON = join(USER_DATA, 'prefs.json')
const SCHEDULE_JSON = join(USER_DATA, 'schedule.json')
const TODOS_JSON = join(USER_DATA, 'todos.json')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
const readPrefs = () => JSON.parse(readFileSync(PREFS_JSON, 'utf8'))

async function waitFor(fn, label, tries = 24) {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return
    await sleep(250)
  }
  throw new Error('FAIL: 超时未满足 ' + label)
}

const main = async () => {
  const backups = [PREFS_JSON, SCHEDULE_JSON, TODOS_JSON].map((f) => [
    f,
    existsSync(f) ? readFileSync(f, 'utf8') : null
  ])
  for (const f of [PREFS_JSON, SCHEDULE_JSON, TODOS_JSON]) if (existsSync(f)) unlinkSync(f)
  writeFileSync(PREFS_JSON, '{}\n', 'utf8')
  writeFileSync(TODOS_JSON, JSON.stringify({ todos: [] }, null, 2), 'utf8')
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
      console.log('[收尾] prefs.json / schedule.json / todos.json 已恢复')
    } catch (e) {
      console.error('[收尾] 恢复失败:', e.message)
    }
  }

  try {
    const islandWs = await connect()
    await sleep(1200)

    // —— N1 默认开着 ——
    const before = await cdp(islandWs, `window.island.notifyList()`)
    assert(before && before.enabled === true, 'N1 默认应 enabled=true，实际 ' + JSON.stringify(before?.enabled))
    console.log('[1] N1 通过：默认通知进岛')

    // —— N2 设置卡片 ——
    await cdp(islandWs, `window.island.openSettings('general'); 1`)
    const settingsWs = await connect('settings.html')
    await waitFor(
      async () => (await cdp(settingsWs, `!!document.querySelector('[data-notify-in-island]')`)) === true,
      'N2 设置页出现通知开关'
    )
    const card = await cdp(
      settingsWs,
      `(()=>{
        const card=[...document.querySelectorAll('.set-card')].find(c=>c.querySelector('[data-notify-in-island]'));
        const row=card?.querySelector('[data-notify-in-island]')?.closest('.set-row');
        return {
          note: row?.querySelector('.set-note')?.textContent ?? null,
          label: row?.querySelector('.set-label')?.textContent ?? null,
          hint: row?.querySelector('.set-hint')?.textContent ?? null,
          labels: [...(card?.querySelectorAll('.set-label')??[])].map(e=>e.textContent),
          checked: card?.querySelector('[data-notify-in-island]')?.getAttribute('aria-checked') ?? null
        };
      })()`
    )
    console.log('[2] N2 设置卡片:', JSON.stringify(card))
    assert(card.label === '通知', '开关名字应就叫「通知」，实际 ' + JSON.stringify(card.label))
    assert(
      card.labels[0] === '通知' && String(card.labels[1]).includes('开机自启'),
      '通知应在开机自启上面，实际顺序：' + JSON.stringify(card.labels)
    )
    assert(card.note === null, '通知行不应再有解释段落，实际 ' + JSON.stringify(card.note))
    assert(card.hint === null, '通知行不应再有副标题，实际 ' + JSON.stringify(card.hint))
    assert(
      card.labels.some((t) => String(t).includes('数据备份')),
      '通知开关应与开机自启/数据备份等收在同一张卡，实际行：' + JSON.stringify(card.labels)
    )
    assert(card.checked === 'true', 'N2 默认开关应为开，实际 ' + card.checked)

    // —— N3 关掉：列表空、未读 0、刷新也空 ——
    await cdp(settingsWs, `document.querySelector('[data-notify-in-island]').click(); 1`)
    await sleep(500)
    let prefs = readPrefs()
    assert(prefs.notifyInIsland === false, 'N3 应写入 notifyInIsland=false，实际 ' + JSON.stringify(prefs.notifyInIsland))
    const off = await cdp(islandWs, `window.island.notifyList()`)
    console.log('[3] N3 关闭后:', JSON.stringify({ enabled: off.enabled, items: off.items?.length, unread: off.unread }))
    assert(off.enabled === false, 'N3 关闭后 enabled 应为 false')
    assert((off.items ?? []).length === 0, 'N3 关闭后列表应为空')
    assert(off.unread === 0, 'N3 关闭后未读应为 0')
    const offRefresh = await cdp(islandWs, `window.island.notifyRefresh()`)
    assert(offRefresh.enabled === false && (offRefresh.items ?? []).length === 0, 'N3 notifyRefresh 也应返回空')
    // —— N4 再打开恢复 ——
    await cdp(islandWs, `window.island.prefsSet({ notifyInIsland: true })`)
    await sleep(300)
    const on = await cdp(islandWs, `window.island.notifyList()`)
    assert(on.enabled === true, 'N4 重新打开后 enabled 应为 true')
    prefs = readPrefs()
    assert(prefs.notifyInIsland === true, 'N4 偏好应记 true')
    await waitFor(
      async () =>
        (await cdp(settingsWs, `document.querySelector('[data-notify-in-island]')?.getAttribute('aria-checked')`)) ===
        'true',
      'N4 设置开关回到开'
    )
    console.log('[4] N4 通过：重新打开后恢复进岛，开关回显为开')

    console.log('E2E NOTIFY-FILTER PASS')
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
