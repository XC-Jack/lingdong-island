// scripts/e2e-battery-states.mjs：电量态 e2e（电量态轮次 2026-11-09）
// 验证四种组合：普通 / 充电 / 充电且低电 / 低电（不充电）。
// 注入方式 [实测]：改 out/main/index.js 的 PowerShell 电量行（渲染层 60s 轮询的最终数据源），
// out/ 在 .gitignore（.gitignore:3），src/ 一字不动；跑前备份、finally 还原 + 校验字节一致。
// 每次注入重启 electron（主进程 30s 缓存），CDP 断言渲染层 DOM：类名 / 数字 / title / aria。
// 断言「弧颜色」走 computed style stroke（charging 绿 / low 红 / 普通 0.85 白）。
// 充电小闪电已按用户要求移除（SPEC-battery-charging-accuracy），四个场景一律断言不存在 .ring-bolt。
// 注意：低电注入用 15|false（PS 单引号），charging 注入用 15|True 与 99|True 两种都测。
import { spawn } from './isolate-userdata.mjs'
import { join } from 'node:path'
import { readFileSync, writeFileSync, copyFileSync, unlinkSync, existsSync } from 'node:fs'
import { near, notNear, parseCssColor, resolveTokensExpr } from './e2e-color.mjs'

const ROOT = join(import.meta.dirname, '..')
const CDP_PORT = 9321
const BUNDLE = join(ROOT, 'out', 'main', 'index.js')
const BACKUP = join(ROOT, '.tmp', 'e2e-battery-main-index.bak')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let passed = 0
let failed = 0
const ok = (name, cond, extra = '') => {
  if (cond) { passed++; console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`) }
  else { failed++; console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`) }
}

async function connect() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      const list = await r.json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {}
    await sleep(500)
  }
  throw new Error('CDP 连不上')
}
function cdp(wsUrl, expression, awaitPromise = false) {
  const ws = new WebSocket(wsUrl)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('cdp timeout')), 20000)
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise } }))
    ws.onmessage = (ev) => { const data = JSON.parse(ev.data); if (data.id !== 1) return; clearTimeout(timer); resolve(data.result?.result?.value); ws.close() }
  })
}

// patch bundle：把电量行换成固定输出。psLine 是 PS 字面量（带 PS 单引号）。
// OLD 与 out/main/index.js 的字符串字面量逐字符对应（TS 里的 \\wmi、\" 在 bundle 里是 \\\\\\\\wmi、\\\\\"）。
const OLD = '$b=Get-CimInstance -ClassName Win32_Battery; $w=@(Get-CimInstance -Namespace root\\\\wmi -ClassName BatteryStatus -ErrorAction SilentlyContinue); if($b){\\"{0}|{1}\\" -f $b.EstimatedChargeRemaining, (($b.BatteryStatus -notin 1) -and -not [bool]($w|Where-Object {$_.Discharging}))}else{\\"null|false\\"}'
function patchBundle(psLine) {
  // 每次都从备份（原版）出发替换，避免上一场景的 patch 残留导致 OLD 找不到
  let src = readFileSync(BACKUP, 'utf8')
  if (!src.includes(OLD)) throw new Error('patch 目标串没找到（out/ 与 src 不同步？先 npm run build）')
  writeFileSync(BUNDLE, src.replace(OLD, `'${psLine}'`), 'utf8')
}

let child = null
async function boot() {
  const exe = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  child = spawn(exe, ['.', `--remote-debugging-port=${CDP_PORT}`], { cwd: ROOT, env, stdio: 'ignore' })
  const wsUrl = await connect()
  // 3 秒：CDP 能连上时渲染层往往还没拿到第一次 status 快照，1.2 秒会读到 has:false（2026-12-13 实测）
  await sleep(3000)
  return wsUrl
}
async function stop() {
  if (child) { child.kill(); child = null }
  await sleep(400)
}

// 每个场景断言一次（收起态）
const DOM_Q = `(() => {
  const el = document.querySelector('.head-battery-ring')
  if (!el) return JSON.stringify({ has: false })
  const fg = el.querySelector('.ring-fg')
  const num = el.querySelector('.ring-num')
  const bolt = el.querySelector('.ring-bolt')
  const stroke = fg ? getComputedStyle(fg).stroke : null
  const numColor = num ? getComputedStyle(num).color : null
  return JSON.stringify({
    has: true,
    cls: String(el.className),
    num: num ? num.textContent : null,
    title: el.getAttribute('title'),
    aria: el.getAttribute('aria-label'),
    hasBolt: !!bolt,
    stroke,
    numColor
  })
})()`

// 2026-11-27（SPEC-fix-e2e-rot-2）：原先这里写死旧色值
//   WHITE rgba(255,255,255,.98) / GREEN rgba(75,214,130,.9) / RED rgba(255,107,107,.9)
// 默认主题换成亮色乳白玻璃后（SPEC-island-themes），弧色是 --ink-1 深色、
// 绿红也各自换了值，断言长期假红。改为启动后读当前主题 token 再算距离。
// tok 由 main 在每次 boot 后解析得到，形状 { '--ink-1': [r,g,b], '--ok': ..., '--danger': ... }
const scenarios = [
  { name: 'S1 普通（80% 不充电）', line: '80|false', patch: true,
    check: (d, tok) => {
      ok('S1 渲染', d.has)
      ok('S1 无 low/charging 类', d.cls.trim() === 'head-battery-ring', d.cls)
      ok('S1 数字 80', d.num === '80', d.num)
      ok('S1 title 电量 80%', d.title === '电量 80%', d.title)
      ok('S1 aria 同 title', d.aria === '电量 80%', d.aria)
      ok('S1 无闪电', !d.hasBolt)
      ok('S1 弧是主题文字色（普通态）', near(parseCssColor(d.stroke), tok['--ink-1']), d.stroke)
      ok('S1 数字非红', notNear(parseCssColor(d.numColor), tok['--danger']), d.numColor)
    } },
  { name: 'S2 充电（99% 充电中）', line: '99|True', patch: true,
    check: (d, tok) => {
      ok('S2 渲染', d.has)
      ok('S2 charging 类', d.cls.includes('charging'), d.cls)
      ok('S2 无 low 类（充电压过低电阈值线以上）', !d.cls.includes('low'), d.cls)
      ok('S2 数字 99', d.num === '99', d.num)
      ok('S2 title 充电中', d.title === '充电中 · 电量 99%', d.title)
      ok('S2 aria 充电中', d.aria === '充电中 · 电量 99%', d.aria)
      ok('S2 无闪电', !d.hasBolt)
      ok('S2 弧是主题成功色（充电）', near(parseCssColor(d.stroke), tok['--ok']), d.stroke)
    } },
  { name: 'S3 充电且低电（15% 充电中）', line: '15|True', patch: true,
    check: (d, tok) => {
      ok('S3 charging 类', d.cls.includes('charging'), d.cls)
      ok('S3 无 low 类（充电优先）', !d.cls.includes('low'), d.cls)
      ok('S3 title 充电中 15%', d.title === '充电中 · 电量 15%', d.title)
      ok('S3 aria 充电中 15%', d.aria === '充电中 · 电量 15%', d.aria)
      ok('S3 无闪电', !d.hasBolt)
      ok('S3 弧是成功色（不是危险色）', near(parseCssColor(d.stroke), tok['--ok']) && notNear(parseCssColor(d.stroke), tok['--danger']), d.stroke)
      ok('S3 数字非红', notNear(parseCssColor(d.numColor), tok['--danger']), d.numColor)
    } },
  { name: 'S4 低电不充电（15% 没插电）', line: '15|false', patch: true,
    check: (d, tok) => {
      ok('S4 low 类', d.cls.includes('low'), d.cls)
      ok('S4 无 charging 类', !d.cls.includes('charging'), d.cls)
      ok('S4 无闪电', !d.hasBolt)
      ok('S4 title 电量偏低', d.title === '电量偏低 · 15%', d.title)
      ok('S4 aria 电量偏低', d.aria === '电量偏低 · 15%', d.aria)
      ok('S4 弧是危险色（低电）', near(parseCssColor(d.stroke), tok['--danger']), d.stroke)
      ok('S4 数字是危险色', near(parseCssColor(d.numColor), tok['--danger']), d.numColor)
    } }
]

const main = async () => {
  copyFileSync(BUNDLE, BACKUP)
  const before = readFileSync(BUNDLE)
  try {
    for (const sc of scenarios) {
      patchBundle(sc.line)
      const wsUrl = await boot()
      // 先读当前主题 token，断言跟随主题而不是写死色值
      const tok = JSON.parse(await cdp(wsUrl, resolveTokensExpr(['--ink-1', '--ok', '--danger'])))
      const raw = await cdp(wsUrl, DOM_Q)
      const d = JSON.parse(raw)
      console.log(`[${sc.name}] snapshot DOM:`, raw)
      sc.check(d, tok)
      await stop()
    }
  } finally {
    await stop()
    if (existsSync(BACKUP)) {
      copyFileSync(BACKUP, BUNDLE)
      unlinkSync(BACKUP)
    }
  }
  const after = readFileSync(BUNDLE)
  ok('R1 out/main/index.js 还原字节一致', Buffer.compare(before, after) === 0)
  console.log(`== 结果：${passed} 过 / ${failed} 败 ==`)
  process.exit(failed > 0 ? 1 : 0)
}
main().catch(async (e) => {
  console.error('E2E FAIL:', e.message ?? e)
  try { await stop() } catch {}
  if (existsSync(BACKUP)) { copyFileSync(BACKUP, BUNDLE); unlinkSync(BACKUP) }
  process.exit(1)
})
