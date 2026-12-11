#!/usr/bin/env node
/**
 * e2e SPEC-pick-download-browser：更新「直接下载」可选浏览器
 *
 * 跑法：npm run build && node scripts/e2e-update-browser.mjs
 *
 * 数据隔离：scripts/isolate-userdata.mjs（真实用户数据零接触）。
 *
 * 测试钩子：
 *  - ISLAND_FAKE_UPDATE：开发版没有「直接下载」按钮，用它把更新状态伪造为
 *    「有新版本 9.9.9」。
 *  - ISLAND_FAKE_BROWSER_LAUNCH：只把将要启动的 exe/参数写进 startup.log，
 *    不真的拉起浏览器（否则测试会打开下载页、甚至开始下载安装包）。
 *
 * U1 伪造更新状态后，设置「常规」出现「直接下载」拆分按钮（主键 + 右箭头）
 * U2 点右箭头弹出菜单，aria-expanded 同步
 * U3 浏览器列表从主进程枚举出来：与 window.island.updateBrowsers() 一致，中文名不乱码
 * U4 按 Esc 关闭菜单
 * U5 点击菜单外关闭菜单
 * U6 选择具体浏览器：菜单收起，主进程解析出的 exe 与安装包直链正确（v9.9.9）
 * U7 点左半主键：不弹菜单，直接走系统默认浏览器分支（假启动记录直链）
 */
import { spawn, execSync } from './isolate-userdata.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { USER_DATA } from './isolate-userdata.mjs'

const ROOT = process.cwd()
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const CDP_PORT = 9321
const STARTUP_LOG = join(USER_DATA, 'startup.log')

let passed = 0
let failed = 0
const ok = (name, cond, extra = '') => {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    console.log(`  ✗ ${name}${extra ? ' —— ' + extra : ''}`)
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const IS_SETTINGS = (t) => (t.url ?? '').includes('settings.html')

async function listTargets() {
  try {
    return (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).filter((t) => t.type === 'page')
  } catch {
    return []
  }
}

async function evalOnTarget(expr, wantSettings) {
  let lastErr = null
  for (let i = 0; i < 40; i++) {
    try {
      const pages = await listTargets()
      const page = pages.find((t) => IS_SETTINGS(t) === wantSettings)
      if (!page) throw new Error(wantSettings ? 'no settings target' : 'no page target')
      const ws = new WebSocket(page.webSocketDebuggerUrl)
      const r = await new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('cdp timeout')), 15000)
        ws.onopen = () =>
          ws.send(
            JSON.stringify({
              id: 1,
              method: 'Runtime.evaluate',
              params: { expression: expr, returnByValue: true, awaitPromise: true, includeCommandLineAPI: true }
            })
          )
        ws.onmessage = (ev) => {
          const m = JSON.parse(ev.data)
          if (m.id === 1) {
            clearTimeout(timer)
            ws.close()
            res(m.result)
          }
        }
        ws.onerror = rej
      })
      if (r?.exceptionDetails) throw new Error('eval 异常：' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text))
      return r?.result?.value
    } catch (e) {
      lastErr = e
      await sleep(500)
    }
  }
  throw lastErr ?? new Error('cdp failed')
}
const islandEval = (expr) => evalOnTarget(expr, false)
const settingsEval = (expr) => evalOnTarget(expr, true)

function killApp() {
  try {
    execSync('taskkill /IM electron.exe /T /F', { stdio: 'ignore' })
  } catch {
    /* 无进程 */
  }
}

async function startApp() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.ISLAND_FAKE_UPDATE = JSON.stringify({ stage: 'available', version: '9.9.9', current: '0.0.0' })
  env.ISLAND_FAKE_BROWSER_LAUNCH = '1'
  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: ROOT,
    env,
    stdio: 'ignore'
  })
  await sleep(3500)
  return child
}

async function stopApp(child) {
  try {
    child.kill('SIGKILL')
  } catch {
    /* 已退 */
  }
  killApp()
  await sleep(1200)
}

/** 轮询直到菜单里的「正在查找浏览器…」消失 */
async function waitBrowsersLoaded() {
  for (let i = 0; i < 30; i++) {
    const loading = await settingsEval(
      `!!Array.from(document.querySelectorAll('.set-browser-tip')).find(e => e.textContent.includes('正在查找'))`
    )
    if (!loading) return true
    await sleep(300)
  }
  return false
}

const menuNames = () =>
  settingsEval(`Array.from(document.querySelectorAll('.set-browser-menu .set-browser-name')).map(e => e.textContent)`)

/** 拆分按钮的右半：点它才弹浏览器列表 */
const clickArrow = () =>
  settingsEval(`(() => {
    const b = document.querySelector('.set-split-arrow')
    if (!b) return 'no-arrow'
    b.click()
    return 'ok'
  })()`)

/** 拆分按钮的左半：直接用系统默认浏览器下载 */
const clickMain = () =>
  settingsEval(`(() => {
    const b = document.querySelector('.set-split-main')
    if (!b) return 'no-main'
    b.click()
    return 'ok'
  })()`)

const isMenuOpen = () => settingsEval(`!!document.querySelector('.set-browser-menu')`)

let child = null
try {
  killApp()
  await sleep(800)
  child = await startApp()

  // ========== U1 拆分按钮可见 ==========
  {
    await islandEval(`(window.island.openSettings('general'), 'ok')`)
    await sleep(1800)
    const btn = await settingsEval(`(() => {
      const main = document.querySelector('.set-split-main')
      const arrow = document.querySelector('.set-split-arrow')
      if (!main || !arrow) return null
      return {
        text: main.textContent.trim(),
        arrowLabel: arrow.getAttribute('aria-label'),
        haspopup: arrow.getAttribute('aria-haspopup'),
        expanded: arrow.getAttribute('aria-expanded')
      }
    })()`)
    ok('U1a 伪造更新状态后出现「直接下载」拆分按钮', !!btn, JSON.stringify(btn))
    ok('U1b 主键文案是「直接下载」', !!btn && btn.text === '直接下载', JSON.stringify(btn))
    ok(
      'U1c 右箭头声明 aria-haspopup=menu 且初始收起',
      !!btn && btn.haspopup === 'menu' && btn.expanded === 'false' && btn.arrowLabel === '选择下载用的浏览器',
      JSON.stringify(btn)
    )
  }

  // ========== U2 点右箭头弹菜单 ==========
  {
    const r = await clickArrow()
    ok('U2a 点右箭头成功', r === 'ok', r)
    await sleep(300)
    ok('U2b 菜单已弹出', (await isMenuOpen()) === true)
    const expanded = await settingsEval(`document.querySelector('.set-split-arrow')?.getAttribute('aria-expanded')`)
    ok('U2c aria-expanded 同步为 true', expanded === 'true', expanded)
  }

  // ========== U3 枚举结果 ==========
  {
    const loaded = await waitBrowsersLoaded()
    ok('U3a 浏览器列表加载完成（不再显示「正在查找浏览器…」）', loaded === true)
    const names = await menuNames()
    const expected = await settingsEval(`window.island.updateBrowsers().then(list => list.map(b => b.name))`)
    ok('U3b 菜单项与 IPC 返回的浏览器列表一致', JSON.stringify(names) === JSON.stringify(expected), `菜单 ${JSON.stringify(names)} / IPC ${JSON.stringify(expected)}`)
    ok('U3c 至少枚举到一个已安装浏览器', Array.isArray(expected) && expected.length >= 1, JSON.stringify(expected))
    ok('U3d 浏览器名非空且无乱码', names.every((n) => typeof n === 'string' && n.length > 0 && !n.includes('�')), JSON.stringify(names))
    const defaultCount = await settingsEval(`document.querySelectorAll('.set-browser-tag').length`)
    ok('U3e 「默认」标记最多一个', defaultCount <= 1, `实际 ${defaultCount}`)
  }

  // ========== U4 Esc 关闭 ==========
  {
    await settingsEval(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), 'ok')`)
    await sleep(300)
    ok('U4 按 Esc 关闭菜单', (await isMenuOpen()) === false)
  }

  // ========== U5 点菜单外关闭 ==========
  {
    await clickArrow()
    await sleep(300)
    const opened = await isMenuOpen()
    await settingsEval(
      `(document.querySelector('.set-content').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })), 'ok')`
    )
    await sleep(300)
    ok('U5 点击菜单外关闭菜单', opened === true && (await isMenuOpen()) === false)
  }

  // ========== U6 选具体浏览器 ==========
  {
    await clickArrow()
    await waitBrowsersLoaded()
    const names = await menuNames()
    const target = names[0]
    const beforeSize = existsSync(STARTUP_LOG) ? readFileSync(STARTUP_LOG, 'utf8').length : 0
    const clicked = await settingsEval(`(() => {
      const name = ${JSON.stringify(target)}
      const btn = Array.from(document.querySelectorAll('.set-browser-item')).find(e => e.querySelector('.set-browser-name')?.textContent === name)
      if (!btn) return 'no-item'
      btn.click()
      return 'ok'
    })()`)
    ok('U6a 点到具体浏览器项', clicked === 'ok' && typeof target === 'string' && target.length > 0, `${clicked} / ${target}`)
    await sleep(300)
    ok('U6b 选完后菜单收起', (await isMenuOpen()) === false)

    // 假启动会把命令写进 startup.log；等异步日志落盘
    let tail = ''
    for (let i = 0; i < 20; i++) {
      tail = existsSync(STARTUP_LOG) ? readFileSync(STARTUP_LOG, 'utf8').slice(beforeSize) : ''
      if (tail.includes('update: fake launch')) break
      await sleep(250)
    }
    ok('U6c 主进程收到选择并走了指定浏览器分支', tail.includes('update: fake launch'), tail.slice(-300))
    ok(
      'U6d 安装包直链（v9.9.9）被放进启动参数',
      tail.includes('releases/download/v9.9.9/Lingdong-Island-Setup-9.9.9.exe'),
      tail.slice(-300)
    )
  }

  // ========== U7 主键直接走系统默认浏览器 ==========
  {
    const beforeSize = existsSync(STARTUP_LOG) ? readFileSync(STARTUP_LOG, 'utf8').length : 0
    const r = await clickMain()
    ok('U7a 点主键成功', r === 'ok', r)
    await sleep(300)
    ok('U7b 点主键不弹菜单', (await isMenuOpen()) === false)
    let tail = ''
    for (let i = 0; i < 20; i++) {
      tail = existsSync(STARTUP_LOG) ? readFileSync(STARTUP_LOG, 'utf8').slice(beforeSize) : ''
      if (tail.includes('update: fake launch default')) break
      await sleep(250)
    }
    ok('U7c 主键走系统默认浏览器分支', tail.includes('update: fake launch default'), tail.slice(-300))
    ok(
      'U7d 主键也使用同一个安装包直链',
      tail.includes('releases/download/v9.9.9/Lingdong-Island-Setup-9.9.9.exe'),
      tail.slice(-300)
    )
  }
} catch (e) {
  failed++
  console.log('  ✗ 脚本异常：' + (e?.stack ?? e))
} finally {
  if (child) await stopApp(child)
}

console.log(`\n结果：PASS ${passed} / FAIL ${failed}`)
process.exit(failed > 0 ? 1 : 0)
