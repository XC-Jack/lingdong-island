// e2e-widget-size.mjs：组件网格三档尺寸 + 编辑态（SPEC-widget-sizes）
// S1  默认六卡全小、网格不滚动、prefs 里没有 widgetSizes
// S2  长按 400ms 进入编辑态（抖动类 + 完成），松手不打开页面
// S3  编辑态点待办 → 尺寸菜单，三项，当前「小」打勾
// S4  选「大」→ 两列两行、网格可滚动、写 prefs、大卡渲染任务
// S5  大卡里勾任务 → todos.json 变化
// S6  选「中」→ 两列一行
// S7  选「小」→ 恢复原状、删除 prefs 字段、无滚动
// S8  选「大」后重启 → 尺寸保持
// S9  设置窗口改页面顺序（直接改 prefs.json）→ 尺寸不丢
// S10 混排下拖动换位 → 顺序变化并写盘
// S11 Esc 退出编辑态；之后点击卡片能正常打开页面
// S12 混排向下拖到网格下边缘：自动滚动生效且有上限（不无限下坠）
// 用法：node scripts/e2e-widget-size.mjs（自动启动 electron，CDP 端口 9321）
// 注意：只改隔离目录 .tmp/e2e-userdata 里的数据，不碰真实用户数据。
import { spawn } from './isolate-userdata.mjs'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'

const ROOT = join(import.meta.dirname, '..')
const CDP_PORT = 9321
const USER_DATA = join(process.env.APPDATA, 'lingdong-island')
const PREF_JSON = join(USER_DATA, 'prefs.json')
const TODO_JSON = join(USER_DATA, 'todos.json')
const ZOOM = 0.75

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let passed = 0
const fail = (msg) => {
  console.error(`[FAIL] ${msg}`)
  process.exitCode = 1
}
const ok = (msg) => {
  console.log(`[PASS] ${msg}`)
  passed++
}
const readJson = (p, fallback) => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return fallback
  }
}

async function connect() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      const list = await r.json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {
      /* 还没起 */
    }
    await sleep(500)
  }
  throw new Error('CDP 连不上')
}

async function openSession() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(
    join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    ['.', `--remote-debugging-port=${CDP_PORT}`],
    { cwd: ROOT, env, stdio: 'ignore' }
  )
  const ws = new WebSocket(await connect())
  await new Promise((r) => (ws.onopen = r))
  let id = 0
  const call = (method, params = {}) => {
    const myId = ++id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} timeout`)), 20000)
      const onMsg = (ev) => {
        const d = JSON.parse(ev.data)
        if (d.id !== myId) return
        clearTimeout(timer)
        ws.removeEventListener('message', onMsg)
        d.error ? reject(new Error(JSON.stringify(d.error))) : resolve(d.result)
      }
      ws.addEventListener('message', onMsg)
      ws.send(JSON.stringify({ id: myId, method, params }))
    })
  }
  // 窗口若被别的窗口遮住，Chromium 会把页面当 hidden 并停掉 rAF，
  // 展开入场那段逐帧逻辑就永远跑不完（实测 island-entrance 卡住、窗口停在半路）。
  // 拉到前台再测，避免机器上开着别的窗口时随机失败。
  await call('Page.bringToFront').catch(() => {})
  const evalJs = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '页面异常')
    return r.result?.value
  }
  const mouse = (type, x, y) =>
    call('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1
    })
  const close = async () => {
    ws.close()
    child.kill()
    await sleep(1200)
  }
  return { evalJs, mouse, close }
}

async function expandGrid(s) {
  await sleep(2200)
  await s.evalJs(`document.querySelector('.island').click(); 1`)
  await sleep(1000)
}

const centerOf = (s, page) =>
  s
    .evalJs(
      `(() => { const r = document.querySelector('.widget[data-page="${page}"]').getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }) })()`
    )
    .then(JSON.parse)

const orderOf = (s) => s.evalJs(`JSON.stringify([...document.querySelectorAll('.widget[data-page]')].map(c=>c.dataset.page))`)
const prefs = () => readJson(PREF_JSON, {})
const pagesOf = () => prefs()?.pagesCustom?.pages ?? null
const sizesOf = () => prefs()?.widgetSizes ?? null
const sameArr = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const PREF_BASE = JSON.stringify(
  {
    musicIntro: true,
    noteIntro: true,
    pagesCustom: {
      pages: [0, 1, 2, 3, 4, 5],
      collapsed: { pet: true, clock: true, battery: true, net: true, todo: true, bell: true },
      order: ['battery', 'pet', 'clock', 'net', 'todo', 'bell']
    }
  },
  null,
  2
)
const TODO_BASE = JSON.stringify(
  {
    todos: [
      { id: 't-loose-1', text: '把设计稿导出给客户', done: false, createdAt: 1700000000001 },
      { id: 't-loose-2', text: '给妈妈回电话', done: false, createdAt: 1700000000002 },
      { id: 't-loose-3', text: '已经做完的事', done: true, createdAt: 1700000000003 }
    ]
  },
  null,
  2
)

let session = null
try {
  writeFileSync(PREF_JSON, PREF_BASE, 'utf8')
  writeFileSync(TODO_JSON, TODO_BASE, 'utf8')
  writeFileSync(join(USER_DATA, 'schedule.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')

  session = await openSession()
  await expandGrid(session)

  // ---------- S1 默认全小 ----------
  const base = JSON.parse(
    await session.evalJs(`(() => {
      const body = document.querySelector('.wg-body')
      const cards = [...document.querySelectorAll('.widget[data-page]')]
      const island = document.querySelector('.island').getBoundingClientRect()
      return JSON.stringify({
        count: cards.length,
        sized: cards.filter(c => c.classList.contains('size-md') || c.classList.contains('size-lg')).length,
        scrollH: body.scrollHeight,
        clientH: body.clientHeight,
        islandH: Math.round(island.height / ${ZOOM})
      })
    })()`)
  )
  if (base.count === 6) ok(`S1a 网格 6 张卡`)
  else fail(`S1a 期望 6 张卡，got ${base.count}`)
  if (base.sized === 0) ok(`S1b 默认没有中/大卡`)
  else fail(`S1b 默认就有 ${base.sized} 张中/大卡`)
  if (base.scrollH <= base.clientH + 2) ok(`S1c 全小卡时不滚动（${base.scrollH} ≤ ${base.clientH}）`)
  else fail(`S1c 全小卡却溢出：scrollH=${base.scrollH} clientH=${base.clientH}`)
  if (base.islandH === 362) ok(`S1d 岛高未变（${base.islandH} 布局 px）`)
  else fail(`S1d 岛高变了：${base.islandH}`)
  if (sizesOf() === null) ok(`S1e prefs.json 里没有 widgetSizes`)
  else fail(`S1e prefs.json 不该有 widgetSizes：${JSON.stringify(sizesOf())}`)

  // ---------- S2 长按进入编辑态 ----------
  const c0 = await centerOf(session, 0)
  await session.mouse('mousePressed', c0.x, c0.y)
  await sleep(450)
  await session.mouse('mouseReleased', c0.x, c0.y)
  await sleep(500)
  const edit = JSON.parse(
    await session.evalJs(`JSON.stringify({
      edit: !!document.querySelector('.wg-body.wg-edit'),
      done: !!document.querySelector('.wg-done'),
      grid: !!document.querySelector('.widget-grid'),
      page: !!document.querySelector('.page-fade')
    })`)
  )
  if (edit.edit && edit.done) ok(`S2a 长按 400ms 进入编辑态（抖动 + 完成）`)
  else fail(`S2a 没进入编辑态：${JSON.stringify(edit)}`)
  if (edit.grid && !edit.page) ok(`S2b 进入编辑态的那次松手没有打开页面`)
  else fail(`S2b 误打开了页面：${JSON.stringify(edit)}`)

  // ---------- S3 尺寸菜单 ----------
  await session.evalJs(`document.querySelector('.widget[data-page="0"]').click(); 1`)
  await sleep(300)
  const menu = JSON.parse(
    await session.evalJs(`JSON.stringify({
      open: !!document.querySelector('.wg-size-pop'),
      opts: document.querySelectorAll('.wg-size-opt').length,
      on: document.querySelector('.wg-size-opt.on .wg-size-name')?.textContent ?? null
    })`)
  )
  if (menu.open && menu.opts === 3) ok(`S3a 点待办弹出尺寸菜单，三项`)
  else fail(`S3a 尺寸菜单不对：${JSON.stringify(menu)}`)
  if (menu.on === '小') ok(`S3b 当前尺寸「小」被勾选`)
  else fail(`S3b 当前勾选不对：${JSON.stringify(menu)}`)

  // ---------- S4 选「大」 ----------
  await session.evalJs(`[...document.querySelectorAll('.wg-size-opt')].find(b=>b.textContent.includes('大')).click(); 1`)
  await sleep(600)
  const large = JSON.parse(
    await session.evalJs(`(() => {
      const card = document.querySelector('.widget[data-page="0"]')
      const r = card.getBoundingClientRect()
      const small = document.querySelector('.widget[data-page="1"]').getBoundingClientRect()
      const body = document.querySelector('.wg-body')
      return JSON.stringify({
        lg: card.classList.contains('size-lg'),
        wRatio: r.width / small.width,
        hRatio: r.height / small.height,
        tasks: card.querySelectorAll('.wg-task').length,
        scroll: body.scrollHeight > body.clientHeight + 2
      })
    })()`)
  )
  if (large.lg && large.wRatio > 1.9) ok(`S4a 待办卡变成两列宽（宽比 ${large.wRatio.toFixed(2)}）`)
  else fail(`S4a 没有变成两列宽：${JSON.stringify(large)}`)
  if (large.hRatio > 1.9) ok(`S4b 待办卡变成两行高（高比 ${large.hRatio.toFixed(2)}）`)
  else fail(`S4b 没有变成两行高：${JSON.stringify(large)}`)
  if (large.scroll) ok(`S4c 大卡让网格开始纵向滚动`)
  else fail(`S4c 大卡后网格仍不滚动：${JSON.stringify(large)}`)
  if (large.tasks >= 3) ok(`S4d 大卡渲染了 ${large.tasks} 条任务`)
  else fail(`S4d 大卡任务数不对：${large.tasks}`)
  await sleep(300)
  if (sizesOf()?.['0'] === 'lg') ok(`S4e prefs.widgetSizes["0"] === "lg"`)
  else fail(`S4e 尺寸没落盘：${JSON.stringify(sizesOf())}`)

  // ---------- S5 大卡里勾任务 ----------
  const beforeTodo = readJson(TODO_JSON, { todos: [] }).todos.find((t) => t.id === 't-loose-1')?.done
  await session.evalJs(`document.querySelector('.widget[data-page="0"] .wg-task:not(.done)').click(); 1`)
  await sleep(700)
  const afterTodo = readJson(TODO_JSON, { todos: [] }).todos.find((t) => t.id === 't-loose-1')?.done
  const doneCount = await session.evalJs(`document.querySelectorAll('.widget[data-page="0"] .wg-task.done').length`)
  if (beforeTodo === false && afterTodo === true && doneCount >= 2) ok(`S5 大卡里勾选生效（todos.json + 列表）`)
  else fail(`S5 勾选没生效：before=${beforeTodo} after=${afterTodo} doneCount=${doneCount}`)
  // 再点一次恢复，避免影响后面的计数断言（本轮不再断言数字）
  await session.evalJs(`document.querySelector('.widget[data-page="0"] .wg-task.done')?.click(); 1`)
  await sleep(500)

  // ---------- S6 选「中」 ----------
  await session.evalJs(`document.querySelector('.widget[data-page="0"]').click(); 1`)
  await sleep(200)
  await session.evalJs(`[...document.querySelectorAll('.wg-size-opt')].find(b=>b.textContent.includes('中')).click(); 1`)
  await sleep(500)
  const medium = JSON.parse(
    await session.evalJs(`(() => {
      const card = document.querySelector('.widget[data-page="0"]')
      const small = document.querySelector('.widget[data-page="1"]').getBoundingClientRect()
      const r = card.getBoundingClientRect()
      return JSON.stringify({ md: card.classList.contains('size-md'), wRatio: r.width / small.width, hRatio: r.height / small.height })
    })()`)
  )
  if (medium.md && medium.wRatio > 1.9 && medium.hRatio < 1.3) ok(`S6 中卡为两列宽一行高`)
  else fail(`S6 中卡尺寸不对：${JSON.stringify(medium)}`)

  // ---------- S7 选回「小」 ----------
  await session.evalJs(`document.querySelector('.widget[data-page="0"]').click(); 1`)
  await sleep(200)
  await session.evalJs(`[...document.querySelectorAll('.wg-size-opt')].find(b=>b.textContent.includes('小')).click(); 1`)
  await sleep(600)
  const back = JSON.parse(
    await session.evalJs(`(() => {
      const card = document.querySelector('.widget[data-page="0"]')
      const body = document.querySelector('.wg-body')
      return JSON.stringify({
        plain: !card.classList.contains('size-md') && !card.classList.contains('size-lg'),
        scroll: body.scrollHeight > body.clientHeight + 2
      })
    })()`)
  )
  if (back.plain && !back.scroll) ok(`S7a 选回小卡：布局恢复、不再滚动`)
  else fail(`S7a 没恢复：${JSON.stringify(back)}`)
  await sleep(300)
  if (sizesOf() === null) ok(`S7b prefs.widgetSizes 字段已删除`)
  else fail(`S7b 字段没删：${JSON.stringify(sizesOf())}`)

  // ---------- S8 大卡 + 重启保持 ----------
  await session.evalJs(`document.querySelector('.widget[data-page="0"]').click(); 1`)
  await sleep(200)
  await session.evalJs(`[...document.querySelectorAll('.wg-size-opt')].find(b=>b.textContent.includes('大')).click(); 1`)
  await sleep(600)
  await session.close()
  session = null

  const s2 = await openSession()
  session = s2
  await expandGrid(s2)
  const persisted = await s2.evalJs(
    `document.querySelector('.widget[data-page="0"]')?.classList.contains('size-lg') ?? false`
  )
  if (persisted === true) ok(`S8 重启后大卡保持`)
  else fail(`S8 重启后尺寸丢了`)

  // ---------- S9 设置窗口改页面顺序 → 尺寸不丢 ----------
  // 模拟设置窗口的写盘：只改 pagesCustom（与 SettingsApp 的 payload 同形），保留 widgetSizes
  const p = prefs()
  writeFileSync(
    PREF_JSON,
    JSON.stringify(
      {
        ...p,
        pagesCustom: { ...p.pagesCustom, pages: [5, 4, 3, 2, 1, 0] }
      },
      null,
      2
    ),
    'utf8'
  )
  await session.close()
  session = null
  const s3 = await openSession()
  session = s3
  await expandGrid(s3)
  const afterOrder = await s3.evalJs(
    `document.querySelector('.widget[data-page="0"]')?.classList.contains('size-lg') ?? false`
  )
  if (afterOrder === true && sizesOf()?.['0'] === 'lg') ok(`S9 改页面顺序后尺寸仍保留`)
  else fail(`S9 改顺序把尺寸弄丢了：card=${afterOrder} prefs=${JSON.stringify(sizesOf())}`)

  // ---------- S10 混排下拖动换位 ----------
  const beforeOrder = JSON.parse(await orderOf(s3))
  // 卡片 0 现在是大卡（占两行），把小卡 1 拖到小卡 2 的位置
  const from = await centerOf(s3, 1)
  const to = await centerOf(s3, 2)
  await s3.mouse('mousePressed', from.x, from.y)
  await sleep(80)
  for (let k = 1; k <= 5; k++) {
    await s3.mouse('mouseMoved', from.x + ((to.x - from.x) * k) / 5, from.y + ((to.y - from.y) * k) / 5)
    await sleep(60)
  }
  const dragState = JSON.parse(
    await s3.evalJs(`JSON.stringify({
      dragging: !!document.querySelector('.wg-dragging'),
      target: !!document.querySelector('.wg-target')
    })`)
  )
  if (dragState.dragging && dragState.target) ok(`S10a 混排拖动：被拖卡跟手 + 落点高亮`)
  else fail(`S10a 混排拖动没有正确状态：${JSON.stringify(dragState)}`)
  await s3.mouse('mouseReleased', to.x, to.y)
  await sleep(700)
  const afterDrag = JSON.parse(await orderOf(s3))
  if (!sameArr(beforeOrder, afterDrag)) ok(`S10b 松手后顺序变化：${beforeOrder.join(',')} → ${afterDrag.join(',')}`)
  else fail(`S10b 顺序没变：${afterDrag.join(',')}`)
  await sleep(300)
  if (sameArr(pagesOf(), afterDrag.map(Number))) ok(`S10c 新顺序写进 prefs.json`)
  else fail(`S10c 顺序没写盘：${JSON.stringify(pagesOf())}`)

  // ---------- S10d 混排：拖到顶部边缘、指针停在第二列上方 → 仍落到第一位 ----------
  // 用户反馈：大卡在场时往上拖到最顶，指针只要停在第二张卡上就换不到第一位，
  // 必须先精确对准第一张。边缘吸附后「拖到最顶 = 第一位」。
  // 大卡在场时网格可滚，最后一张卡可能在视口外 → 先滚到底，保证能按到它
  await s3.evalJs(`(() => { const b = document.querySelector('.wg-body'); b.scrollTop = b.scrollHeight; return 1 })()`)
  await sleep(300)
  const orderS10d = JSON.parse(await orderOf(s3))
  const dragPage = Number(orderS10d[orderS10d.length - 1])
  // 按大卡的顶部留白区起拖：大卡中心落在任务按钮上，任务按钮会 stopPropagation（不触发拖动）
  const grabD = JSON.parse(
    await s3.evalJs(`(() => {
      const r = document.querySelector('.widget[data-page="${dragPage}"]').getBoundingClientRect()
      return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 4) })
    })()`)
  )
  const bodyBoxD = JSON.parse(
    await s3.evalJs(`(() => {
      const r = document.querySelector('.wg-body').getBoundingClientRect()
      return JSON.stringify({ top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right) })
    })()`)
  )
  // x 故意落在右半（第二列的横向范围），y 停在网格顶部边缘带内
  const edgeX = Math.round(bodyBoxD.left + (bodyBoxD.right - bodyBoxD.left) * 0.72)
  const edgeY = bodyBoxD.top + 6
  await s3.mouse('mousePressed', grabD.x, grabD.y)
  await sleep(80)
  for (let k = 1; k <= 6; k++) {
    await s3.mouse('mouseMoved', grabD.x + ((edgeX - grabD.x) * k) / 6, grabD.y + ((edgeY - grabD.y) * k) / 6)
    await sleep(50)
  }
  await sleep(250)
  await s3.mouse('mouseReleased', edgeX, edgeY)
  await sleep(700)
  const afterEdge = JSON.parse(await orderOf(s3))
  if (Number(afterEdge[0]) === dragPage) ok(`S10d 拖到顶部边缘（第二列上方）落到第一位：${afterEdge.join(',')}`)
  else fail(`S10d 顶边没落到第一位：拖的是 ${dragPage}，结果 ${afterEdge.join(',')}`)
  await sleep(300)
  if (sameArr(pagesOf(), afterEdge.map(Number))) ok(`S10e 边缘换位后的顺序写进 prefs.json`)
  else fail(`S10e 边缘换位没写盘：${JSON.stringify(pagesOf())}`)

  // ---------- S11 Esc 退出编辑 + 正常点击 ----------
  // 先长按进编辑态，再按 Esc：只退出编辑，不收起岛
  const e0 = await centerOf(s3, Number(afterDrag[0]))
  await s3.mouse('mousePressed', e0.x, e0.y)
  await sleep(450)
  await s3.mouse('mouseReleased', e0.x, e0.y)
  await sleep(400)
  const inEdit = await s3.evalJs(`!!document.querySelector('.wg-body.wg-edit')`)
  if (inEdit === true) ok(`S11a 长按进入编辑态`)
  else fail(`S11a 长按没进编辑态`)
  await s3.evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`)
  await sleep(300)
  const exited = JSON.parse(
    await s3.evalJs(`JSON.stringify({
      edit: !!document.querySelector('.wg-body.wg-edit'),
      expanded: !!document.querySelector('.widget-grid')
    })`)
  )
  if (exited.edit === false && exited.expanded === true) ok(`S11b Esc 退出编辑态，岛没有收起`)
  else fail(`S11b Esc 行为不对：${JSON.stringify(exited)}`)

  const first = afterDrag[0]
  const cc = await centerOf(s3, Number(first))
  await s3.mouse('mousePressed', cc.x, cc.y)
  await sleep(120)
  await s3.mouse('mouseReleased', cc.x, cc.y)
  await sleep(1000)
  const opened = await s3.evalJs(
    `JSON.stringify({ grid: !!document.querySelector('.widget-grid'), page: !!document.querySelector('.page-fade') })`
  )
  if (opened.includes('"page":true') && opened.includes('"grid":false')) ok(`S11c 退出编辑后短按仍能打开组件页`)
  else fail(`S11c 短按没打开页面：${opened}`)

  // ---------- S12 混排向下拖到边缘：自动滚动必须有上限 ----------
  // 回归 2026-11-29 用户报「组件往下拖，界面会一直往下拖」：被拖卡的 transform 会撑大
  // scrollHeight，按实时 scrollHeight 滚就会越滚越远。正确行为是夹在起拖时的可滚范围内。
  await s3.evalJs(`document.querySelector('.panel-back')?.click(); 1`)
  await sleep(900)
  // 从确定的位置开始：滚到顶
  await s3.evalJs(`(() => { const b = document.querySelector('.wg-body'); if (b) b.scrollTop = 0; return 1 })()`)
  await sleep(300)
  const preScroll = JSON.parse(
    await s3.evalJs(`(() => {
      const b = document.querySelector('.wg-body')
      return JSON.stringify({ top: b.scrollTop, max: b.scrollHeight - b.clientHeight })
    })()`)
  )
  if (preScroll.max > 20) ok(`S12a 前置：大卡让网格可滚动（max=${preScroll.max}）`)
  else fail(`S12a 前置不成立：网格不可滚（max=${preScroll.max}）`)

  const orderS12 = JSON.parse(await orderOf(s3))
  // 第一张现在可能是大卡（S10d 之后）：同样按顶部留白区起拖，别落在任务按钮上
  const grab = JSON.parse(
    await s3.evalJs(`(() => {
      const r = document.querySelector('.widget[data-page="${Number(orderS12[0])}"]').getBoundingClientRect()
      return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 4) })
    })()`)
  )
  const bodyBox = JSON.parse(
    await s3.evalJs(`(() => {
      const r = document.querySelector('.wg-body').getBoundingClientRect()
      return JSON.stringify({ bottom: Math.round(r.bottom), left: Math.round(r.left) })
    })()`)
  )
  await s3.mouse('mousePressed', grab.x, grab.y)
  await sleep(80)
  // 一口气拖到网格下边缘，停住 1.4 秒（让自动滚动跑满）
  await s3.mouse('mouseMoved', grab.x, bodyBox.bottom - 6)
  await sleep(1400)
  const scrollNow = JSON.parse(
    await s3.evalJs(`(() => {
      const b = document.querySelector('.wg-body')
      return JSON.stringify({
        top: b.scrollTop,
        max: b.scrollHeight - b.clientHeight,
        grid: !!document.querySelector('.widget-grid'),
        dragging: !!document.querySelector('.wg-dragging')
      })
    })()`)
  )
  await s3.mouse('mouseReleased', grab.x, bodyBox.bottom - 6)
  await sleep(700)
  if (scrollNow.top > 0) ok(`S12b 拖到下边缘会自动滚动（scrollTop=${scrollNow.top.toFixed(0)}）`)
  else fail(`S12b 没有自动滚动：${JSON.stringify(scrollNow)}`)
  if (scrollNow.top <= preScroll.max + 3) ok(`S12c 自动滚动有上限，没有无限下坠（${scrollNow.top.toFixed(0)} ≤ ${preScroll.max} + 3）`)
  else fail(`S12c 滚动失控：${JSON.stringify(scrollNow)}，起拖时 max=${preScroll.max}`)
  if (scrollNow.grid && scrollNow.dragging) ok(`S12d 滚动期间网格与被拖卡都还在`)
  else fail(`S12d 拖动被中断：${JSON.stringify(scrollNow)}`)
} catch (e) {
  fail(e.message)
} finally {
  if (session) await session.close()
}

console.log(passed > 0 && process.exitCode !== 1 ? `E2E WIDGET-SIZE PASS（${passed} 项）` : 'E2E WIDGET-SIZE FAIL')
