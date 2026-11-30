// e2e-notify-filter.mjs：SPEC-notify-filter 验证
//
// 覆盖：
//   N1 notify:apps 含已配置项（即使当前没读到它的通知），去重排序
//   N2 设置 → 常规出现「通知免打扰」卡片，已配置应用开关为开
//   N3 点开关写 prefs.json；再点取消
//   N4 被过滤应用不出现在 notify:list；未过滤应用保留
//
// 用法：node scripts/e2e-notify-filter.mjs（自动启动 electron，CDP 端口 9321）
// 会临时改写隔离库里的 prefs.json，结束时恢复。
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
  writeFileSync(PREFS_JSON, JSON.stringify({ notifyMutedApps: ['QQ'] }, null, 2), 'utf8')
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

    // —— N1 notify:apps：{id,label}，已配置项保留、按可读名排序 ——
    const apps = await cdp(islandWs, `window.island.notifyApps()`)
    assert(Array.isArray(apps), 'N1 notify:apps 应返回数组')
    assert(
      apps.every((a) => a && typeof a.id === 'string' && typeof a.label === 'string'),
      'N1 每项应为 {id,label}，实际 ' + JSON.stringify(apps)
    )
    const qq = apps.find((a) => a.id === 'QQ')
    assert(qq, 'N1 已配置的 QQ 应出现在可选列表，实际 ' + JSON.stringify(apps))
    assert(qq.label === 'QQ', 'N1 QQ 的可读名应为 QQ，实际 ' + qq.label)
    const sorted = [...apps].sort(
      (a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN') || a.id.localeCompare(b.id, 'zh-Hans-CN')
    )
    assert(JSON.stringify(apps) === JSON.stringify(sorted), 'N1 应用列表应按可读名排序')

    // N1b 可读名映射：已知系统应用 / UWP 包名 / 认不出的 GUID（SPEC-preview-feedback-1）
    const fakeGuid = '{D4E5734A-0E01-447D-B3BD-484C423DF464}'
    await cdp(
      islandWs,
      `window.island.prefsSet({ notifyMutedApps: ['QQ','SecurityCenter','ScreenSketch_8wekyb3d8bbwe',${JSON.stringify(fakeGuid)}] })`
    )
    await sleep(300)
    const apps2 = await cdp(islandWs, `window.island.notifyApps()`)
    const labelOf = (id) => apps2.find((a) => a.id === id)?.label
    assert(labelOf('SecurityCenter') === 'Windows 安全中心', 'N1b SecurityCenter 应映射为 Windows 安全中心，实际 ' + labelOf('SecurityCenter'))
    assert(labelOf('ScreenSketch_8wekyb3d8bbwe') === '截图工具', 'N1b UWP 包名应映射为截图工具，实际 ' + labelOf('ScreenSketch_8wekyb3d8bbwe'))
    assert(labelOf(fakeGuid) === '未知应用', 'N1b GUID 应显示未知应用，实际 ' + labelOf(fakeGuid))
    console.log('[1] N1/N1b 通过：可选应用带可读名、排序与兜底正确')

    // —— N2 设置卡片 ——
    await cdp(islandWs, `window.island.openSettings('general'); 1`)
    const settingsWs = await connect('settings.html')
    await waitFor(
      async () =>
        (await cdp(settingsWs, `!!document.querySelector('[data-muted-app="QQ"]')`)) === true,
      'N2 设置页出现 QQ 开关'
    )
    const checked = await cdp(
      settingsWs,
      `document.querySelector('[data-muted-app="QQ"]').getAttribute('aria-checked')`
    )
    assert(checked === 'true', 'N2 已配置的 QQ 开关应为开，实际 ' + checked)
    console.log('[2] N2 通过：免打扰卡片显示已配置应用且开关为开')

    // —— N3 点开关写偏好 / 取消 ——
    await cdp(settingsWs, `document.querySelector('[data-muted-app="QQ"]').click(); 1`)
    await sleep(500)
    let prefs = readPrefs()
    assert(
      !(prefs.notifyMutedApps ?? []).includes('QQ'),
      'N3 取消勾选后 QQ 应移出，实际 ' + JSON.stringify(prefs.notifyMutedApps)
    )
    // 取消后不再配置：若当前没有 QQ 的通知，这一行会从列表里消失（避免塞一个已不存在的应用）
    await sleep(300)
    const stillShown = await cdp(settingsWs, `!!document.querySelector('[data-muted-app="QQ"]')`)
    if (!stillShown) {
      await cdp(islandWs, `window.island.prefsSet({ notifyMutedApps: ['QQ'] })`)
      await waitFor(
        async () =>
          (await cdp(settingsWs, `!!document.querySelector('[data-muted-app="QQ"]')`)) === true,
        'N3 重新配置后 QQ 回到列表'
      )
    }
    const backOn = await cdp(
      settingsWs,
      `document.querySelector('[data-muted-app="QQ"]').getAttribute('aria-checked')`
    )
    assert(backOn === 'true', 'N3 重新配置后开关应为开，实际 ' + backOn)
    console.log('[3] N3 通过：开关写偏好，重新配置后回显为开')

    // —— N4 列表过滤 ——
    // 取一个当前真实存在的应用（若有），勾上后列表里不应再出现它
    const listBefore = await cdp(islandWs, `window.island.notifyList()`)
    const sample = (listBefore.items ?? []).find((i) => i.app !== 'QQ')
    if (sample) {
      const app = sample.app
      await cdp(islandWs, `window.island.prefsSet({ notifyMutedApps: ['QQ', ${JSON.stringify(app)}] })`)
      await sleep(300)
      const listAfter = await cdp(islandWs, `window.island.notifyList()`)
      const leaked = (listAfter.items ?? []).filter((i) => i.app === app)
      assert(leaked.length === 0, `N4 勾选 ${app} 后列表仍出现该应用 ${leaked.length} 条`)
      // 其它应用不受影响（同一条过滤前列表里除该应用外的条数应保留至少这么多）
      const othersBefore = (listBefore.items ?? []).filter((i) => i.app !== app && i.app !== 'QQ').length
      const othersAfter = (listAfter.items ?? []).filter((i) => i.app !== app && i.app !== 'QQ').length
      assert(othersAfter === othersBefore, `N4 其它应用条数应不变：${othersBefore} → ${othersAfter}`)
      console.log(`[4] N4 通过：勾选 ${app} 后列表过滤且其它应用不受影响`)
    } else {
      console.log('[4] N4 跳过：当前通知库没有可用的真实应用样本')
    }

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
