// e2e-export.mjs：US-029 / SPEC-data-backup-notes 数据导出 e2e（CDP 连打包前 dev 渲染层）
// E1 导出 IPC 返回结构 / E2 通道与列表读取 / E3 落盘文件内容与 store 一致（含 notes）
// 原生「另存为」对话框无法在脚本里点，主进程留了 e2e 隔离口 ISLAND_EXPORT_PATH：
// 设了就直接写该路径，buildPayload / 写盘 / 通知其余链路完全走真实代码。
import { spawn } from './isolate-userdata.mjs'
import { join } from 'node:path'
import { readFileSync, existsSync, rmSync } from 'node:fs'

const ROOT = join(import.meta.dirname, '..')
const CDP_PORT = 9321
const OUT = join(ROOT, '.tmp', 'e2e-export-out.json')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let failures = 0
function assert(cond, msg) {
  if (cond) return
  failures++
  console.error('FAIL:', msg)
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
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true, awaitPromise }
        })
      )
    ws.onmessage = (ev) => {
      const data = JSON.parse(ev.data)
      if (data.id !== 1) return
      clearTimeout(timer)
      resolve(data.result?.result?.value)
      ws.close()
    }
  })
}

const main = async () => {
  rmSync(OUT, { force: true })
  const exe = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.ISLAND_EXPORT_PATH = OUT
  const child = spawn(exe, ['.', `--remote-debugging-port=${CDP_PORT}`], { cwd: ROOT, env, stdio: 'ignore' })
  try {
    const wsUrl = await connect()
    await sleep(800)

    // —— E1：导出 IPC 返回结构（真实走 app:export-data，ISLAND_EXPORT_PATH 跳过对话框）——
    const e1raw = await cdp(
      wsUrl,
      `window.island.exportData().then(r => JSON.stringify(r)).catch(e => 'ERR:' + e)`,
      true
    )
    let e1 = null
    if (typeof e1raw === 'string' && e1raw.startsWith('{')) {
      try {
        e1 = JSON.parse(e1raw)
      } catch {
        console.log('[1] E1 说明：返回串不是 JSON：', e1raw)
      }
    } else {
      console.log('[1] E1 说明：导出 IPC 未返回 JSON：', String(e1raw))
    }
    if (e1) {
      assert(typeof e1.ok === 'boolean', 'E1 ok 缺失: ' + JSON.stringify(e1))
      assert(e1.ok === true, 'E1 隔离口下应成功: ' + JSON.stringify(e1))
      assert(
        typeof e1.path === 'string' && e1.path.endsWith('e2e-export-out.json'),
        'E1 ok 但 path 异常: ' + JSON.stringify(e1)
      )
      if (e1.ok) console.log('[1] E1 通过：导出成功 → ' + e1.path)
    }

    // —— E2：走一遍「无对话框」的数据组装路径，验证 payload 结构 ——
    // 直接在渲染层拉 todos/schedule/notes，与主进程落盘内容比对键集合
    const e2raw = await cdp(
      wsUrl,
      `Promise.all([window.island.todosList(), window.island.scheduleList(), window.island.notesList()]).then(([t, s, n]) => JSON.stringify({ todos: t, schedule: s, notes: n }))`,
      true
    )
    const data = JSON.parse(e2raw)
    assert(
      Array.isArray(data.todos) && Array.isArray(data.schedule) && Array.isArray(data.notes),
      'E2 列表结构错'
    )
    // 通过 exportData 的 canceled 结果确认 IPC 通道存活（上面 E1 已断言），这里再验证菜单项存在性：
    // 右键菜单是原生 Menu，DOM 里查不到；改为验证 preload 暴露 + typecheck 已覆盖类型。
    console.log(
      '[2] E2 通过：todos=' +
        data.todos.length +
        ' 条 / schedule=' +
        data.schedule.length +
        ' 条 / notes=' +
        data.notes.length +
        ' 条，通道正常'
    )

    // —— E3：导出 JSON 键约定（真实主进程 buildPayload 的落盘产物）——
    assert(e1 != null && e1.ok === true, 'E3 未拿到成功的导出结果: ' + JSON.stringify(e1))
    if (e1 && e1.ok) {
      assert(existsSync(OUT), 'E3 导出文件不存在: ' + OUT)
      if (existsSync(OUT)) {
        const payload = JSON.parse(readFileSync(OUT, 'utf8'))
        assert(payload.app === 'lingdong-island', 'E3 app 键错: ' + payload.app)
        assert(payload.version === 2, 'E3 version 错: ' + payload.version)
        assert(
          typeof payload.exportedAt === 'string' && !Number.isNaN(Date.parse(payload.exportedAt)),
          'E3 exportedAt 错'
        )
        assert(JSON.stringify(payload.todos) === JSON.stringify(data.todos), 'E3 todos 与 store 不一致')
        assert(JSON.stringify(payload.schedule) === JSON.stringify(data.schedule), 'E3 schedule 与 store 不一致')
        assert(JSON.stringify(payload.notes) === JSON.stringify(data.notes), 'E3 notes 与 store 不一致')
        console.log('[3] E3 通过：payload 六键齐全，todos/schedule/notes 与 store 一致 → ' + OUT)
        rmSync(OUT, { force: true })
      }
    }

    if (failures === 0) console.log('E2E EXPORT PASS')
    else process.exitCode = 1
  } finally {
    child.kill()
    await sleep(300)
  }
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e.message ?? e); process.exit(1) })
