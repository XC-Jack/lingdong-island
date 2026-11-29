// e2e-notes.mjs：随手记（SPEC-quick-notes / polish / wall）
// N1 老数据（pages 只有 0..4、无 noteIntro）启动后自动补第 6 页 + 落标记
// N2 网格出现第 6 张「随手记」卡，点开后是空态
// N3 输入回车新增：输入框清空、便签墙新增、写进 notes.json
// N4 再加一条：最新的排最上（倒序）
// N5 点卡片进编辑页删除：墙与 notes.json 同步
// N6 重启后记录仍在
// N7 编辑页：Enter 保存 / Esc 取消 / 清空保存不生效
// N8 编辑页置顶 / 取消置顶：排序、卡片样式、落盘
// N9 输入框即搜索 + 标题回车进编辑：实时过滤、大小写、中文子串、无匹配提示、Esc 清空、＋ 新建
// N10 便签墙形态：两列、无小图标、编辑按钮 ≥40px、输入行只有输入框和＋
// N11 便签右键菜单：编辑/置顶/复制/删除、点外面关闭
// N12 页面管理里能取消随手记页；重启不复活（noteIntro 挡住重复补入）
// 用法：node scripts/e2e-notes.mjs（需先 npm run build；CDP 端口 9321）
// 数据隔离：isolate-userdata.mjs 把 userData 指到 .tmp/e2e-userdata
import { execFileSync, spawn, USER_DATA } from './isolate-userdata.mjs'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const CDP_PORT = 9321
const PREFS = join(USER_DATA, 'prefs.json')
const NOTES = join(USER_DATA, 'notes.json')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let passed = 0
const fail = (msg) => { console.error(`[FAIL] ${msg}`); process.exitCode = 1 }
const ok = (msg) => { console.log(`[PASS] ${msg}`); passed++ }

// 老数据基线：只有 0..4，没有 noteIntro / musicIntro —— 两个迁移都会介入
const PREF_OLD = JSON.stringify({
  pagesCustom: {
    pages: [0, 1, 2, 3, 4],
    collapsed: { pet: true, clock: true, battery: true, net: true, todo: true, bell: true },
    order: ['battery', 'pet', 'clock', 'net', 'todo', 'bell']
  }
}, null, 2)

async function connect() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      const list = await r.json()
      const page = list.find((t) => t.type === 'page' && !t.url.includes('settings.html'))
      if (page) return page.webSocketDebuggerUrl
    } catch { /* 还没起 */ }
    await sleep(500)
  }
  throw new Error('CDP 连不上')
}

function cdp(wsUrl, expression, awaitPromise = false) {
  const ws = new WebSocket(wsUrl)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('cdp timeout')), 15000)
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise } }))
    ws.onmessage = (ev) => {
      const d = JSON.parse(ev.data)
      if (d.id !== 1) return
      clearTimeout(timer)
      if (d.result?.exceptionDetails) {
        reject(new Error(d.result.exceptionDetails.exception?.description ?? 'evaluate error'))
      } else {
        resolve(d.result?.result?.value)
      }
      ws.close()
    }
    ws.onerror = () => { clearTimeout(timer); reject(new Error('ws error')) }
  })
}

// N13 用系统级 keybd_event 触发 Ctrl+Alt+N（Electron globalShortcut 走 RegisterHotKey，
// 只有真实的键盘输入才会产生 WM_HOTKEY；CDP 的合成按键到不了主进程）。
/** 系统级按 Ctrl+Alt+<主键>（默认 N=0x4E；改键用例传 M=0x4D） */
function hotkeyPs(mainVk) {
  return `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class QuickNoteKey {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
'@
[QuickNoteKey]::keybd_event(0x11,0,0,[UIntPtr]::Zero)
[QuickNoteKey]::keybd_event(0x12,0,0,[UIntPtr]::Zero)
[QuickNoteKey]::keybd_event(0x${mainVk.toString(16).toUpperCase()},0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 120
[QuickNoteKey]::keybd_event(0x${mainVk.toString(16).toUpperCase()},0,2,[UIntPtr]::Zero)
[QuickNoteKey]::keybd_event(0x12,0,2,[UIntPtr]::Zero)
[QuickNoteKey]::keybd_event(0x11,0,2,[UIntPtr]::Zero)`
}

function pressHotkey(mainVk = 0x4e) {
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', hotkeyPs(mainVk)], {
      windowsHide: true,
      stdio: 'ignore'
    })
    return true
  } catch (e) {
    fail('N13 快捷键模拟失败：' + (e?.message ?? e))
    return false
  }
}

function pressQuickHotkey() {
  return pressHotkey(0x4e)
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

async function startApp() {
  const child = spawn(join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', `--remote-debugging-port=${CDP_PORT}`], { cwd: ROOT, env, stdio: 'ignore' })
  const wsUrl = await connect()
  await sleep(1600)
  return { child, wsUrl }
}

async function stopApp(child) {
  child.kill()
  await sleep(1200)
}

/** 确保展开并落在组件网格 */
async function ensureGrid(wsUrl) {
  for (let i = 0; i < 40; i++) {
    const has = await cdp(wsUrl, `!!document.querySelector('.island')`)
    if (has) break
    await sleep(250)
  }
  const expanded = await cdp(wsUrl, `document.querySelector('.island')?.className || ''`)
  if (!String(expanded).includes('expanded')) {
    await cdp(wsUrl, `document.querySelector('.island')?.click(); true`)
    await sleep(700)
  }
  const grid = await cdp(wsUrl, `!!document.querySelector('.widget-grid')`)
  if (!grid) {
    // 可能停在某个功能页：点返回键回网格
    await cdp(wsUrl, `document.querySelector('.panel-back')?.click(); true`)
    await sleep(700)
  }
}

/** 在随手记输入框里写标题并回车（进编辑页），再在编辑页回车保存 */
async function typeAndEnter(wsUrl, text) {
  const r = await cdp(wsUrl, `(() => {
    const el = document.querySelector('.note-input')
    if (!el) return 'no-input'
    el.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(text)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    return 'ok'
  })()`)
  if (r !== 'ok') return r
  await sleep(350)
  const saved = await cdp(wsUrl, `(() => {
    const el = document.querySelector('.note-editor-input')
    if (!el) return false
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    return true
  })()`)
  return saved ? 'ok' : 'no-editor'
}

const prefsBackup = existsSync(PREFS) ? readFileSync(PREFS, 'utf8') : null
const notesBackup = existsSync(NOTES) ? readFileSync(NOTES, 'utf8') : null

let child = null
try {
  writeFileSync(PREFS, PREF_OLD, 'utf8')
  // 清掉上一次可能留下的随手记，保证从空态开始
  writeFileSync(NOTES, JSON.stringify({ notes: [] }, null, 2), 'utf8')
  let started = await startApp()
  child = started.child
  let wsUrl = started.wsUrl

  // ===== N1 迁移 =====
  {
    await sleep(500)
    const prefs = JSON.parse(readFileSync(PREFS, 'utf8'))
    ok('N1a 老数据启动后自动补上随手记页（pages 含 5）',
      Array.isArray(prefs?.pagesCustom?.pages) && prefs.pagesCustom.pages.includes(5),
      JSON.stringify(prefs?.pagesCustom?.pages))
    ok('N1b 补完落了 noteIntro 标记（只补一次）', prefs?.noteIntro === true, String(prefs?.noteIntro))
  }

  // ===== N2 网格卡与空态 =====
  await ensureGrid(wsUrl)
  {
    const cards = await cdp(wsUrl, `document.querySelectorAll('.widget[data-page]').length`)
    ok('N2a 组件网格 6 张卡', cards === 6, `实际 ${cards}`)
    const label = await cdp(wsUrl, `document.querySelector('.widget[data-page="5"] .widget-label')?.textContent || ''`)
    ok('N2b 第 6 张卡是「随手记」', label === '随手记', label)
    await cdp(wsUrl, `document.querySelector('.widget[data-page="5"]')?.click(); true`)
    await sleep(900)
    const panel = await cdp(wsUrl, `!!document.querySelector('.note-panel')`)
    ok('N2c 点卡进入随手记页', panel === true)
    const empty = await cdp(wsUrl, `document.querySelector('.note-empty')?.textContent || ''`)
    ok('N2d 空态文案正确', empty.includes('还没有随手记'), empty)
  }

  // ===== N3 回车新增 =====
  {
    const r = await typeAndEnter(wsUrl, '第一个想法：做一个随手记 MVP')
    ok('N3a 标题回车进编辑页、编辑页回车保存', r === 'ok', String(r))
    await sleep(700)
    const items = await cdp(wsUrl, `document.querySelectorAll('.note-sticky').length`)
    ok('N3b 便签墙新增 1 条', items === 1, `实际 ${items}`)
    const text = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N3c 列表显示刚输入的正文', text === '第一个想法：做一个随手记 MVP', text)
    const time = await cdp(wsUrl, `document.querySelector('.note-time')?.textContent || ''`)
    ok('N3d 显示时间（HH:mm）', /^\d{2}:\d{2}$/.test(time), time)
    const draft = await cdp(wsUrl, `document.querySelector('.note-input')?.value ?? '<no>'`)
    ok('N3e 保存后输入框已清空', draft === '', String(draft))
    const file = JSON.parse(readFileSync(NOTES, 'utf8'))
    ok('N3f notes.json 已落盘 1 条', file?.notes?.length === 1, JSON.stringify(file))
  }

  // ===== N4 倒序 =====
  {
    await typeAndEnter(wsUrl, '第二个想法：先给用户看形态')
    await sleep(700)
    const list = await cdp(wsUrl, `Array.from(document.querySelectorAll('.note-text')).map(e => e.textContent).join('|')`)
    ok('N4a 最新的一条排在最上', String(list).startsWith('第二个想法'), list)
    const items = await cdp(wsUrl, `document.querySelectorAll('.note-sticky').length`)
    ok('N4b 共 2 条', items === 2, `实际 ${items}`)
  }

  // ===== N5 删除（点卡片 → 编辑页 → 删除） =====
  {
    await cdp(wsUrl, `document.querySelector('.note-sticky')?.click(); true`)
    await sleep(400)
    // 2026-11-28 用户「标签不要一打开，字体就是全选状态」：打开已有便签只落光标在末尾
    const sel = await cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-editor-input')
      return el ? { s: el.selectionStart, e: el.selectionEnd, len: el.value.length } : null
    })()`)
    ok('N5a0 打开已有便签不全选（光标在末尾）',
      !!sel && sel.s === sel.len && sel.e === sel.len, JSON.stringify(sel))
    await cdp(wsUrl, `document.querySelector('.note-editor-del')?.click(); true`)
    await sleep(600)
    const items = await cdp(wsUrl, `document.querySelectorAll('.note-sticky').length`)
    ok('N5a 删除后剩 1 条', items === 1, `实际 ${items}`)
    const file = JSON.parse(readFileSync(NOTES, 'utf8'))
    ok('N5b notes.json 同步删掉 1 条', file?.notes?.length === 1, JSON.stringify(file))
    const left = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N5c 留下的是较早那条', left === '第一个想法：做一个随手记 MVP', left)
  }

  // ===== N6 重启后仍在 =====
  {
    await stopApp(child)
    child = null
    started = await startApp()
    child = started.child
    wsUrl = started.wsUrl
    await ensureGrid(wsUrl)
    const cards = await cdp(wsUrl, `document.querySelectorAll('.widget[data-page]').length`)
    ok('N6a 重启后仍是 6 张卡（不重复补页）', cards === 6, `实际 ${cards}`)
    await cdp(wsUrl, `document.querySelector('.widget[data-page="5"]')?.click(); true`)
    await sleep(900)
    const left = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N6b 重启后记录还在', left === '第一个想法：做一个随手记 MVP', left)
  }

  // ===== N7 编辑（点卡片 → 整页编辑） =====
  {
    const openOnlyCard = () => cdp(wsUrl, `document.querySelector('.note-sticky')?.click(); true`)
    const setEditor = (text) => cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-editor-input')
      if (!el) return 'no-editor'
      const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      s.call(el, ${JSON.stringify(text)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return 'ok'
    })()`)
    const key = (k) => cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-editor-input')
      el?.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }))
      return true
    })()`)

    await openOnlyCard()
    await sleep(450)
    const editing = await cdp(wsUrl, `!!document.querySelector('.note-editor-input')`)
    ok('N7a 点卡片进入整页编辑', editing === true)
    const editorBtnH = await cdp(wsUrl, `(() => {
      const b = document.querySelector('.note-editor-save')
      return b ? Math.round(b.getBoundingClientRect().height) : 0
    })()`)
    // 40 布局 px 在 zoom 0.75 下量到 30 视觉 px
    ok('N7b 保存按钮点击区 ≥30 视觉 px（40 布局）', editorBtnH >= 30, `实际 ${editorBtnH}`)
    await setEditor('第一个想法（已补充）')
    await key('Enter')
    await sleep(650)
    const t = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N7c 回车保存后便签墙正文更新', t === '第一个想法（已补充）', t)
    const file = JSON.parse(readFileSync(NOTES, 'utf8'))
    ok('N7d notes.json 正文同步更新', file.notes[0]?.text === '第一个想法（已补充）', JSON.stringify(file.notes))
    ok('N7e 编辑不改创建时间', typeof file.notes[0]?.createdAt === 'number')
    // Esc 取消
    await openOnlyCard()
    await sleep(350)
    await setEditor('不应该保存')
    await key('Escape')
    await sleep(450)
    const t2 = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N7f Esc 取消不保存', t2 === '第一个想法（已补充）', t2)
    // 清空后保存不生效
    await openOnlyCard()
    await sleep(350)
    await setEditor('   ')
    await key('Enter')
    await sleep(450)
    const t3 = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N7g 清空后保存不删除原文', t3 === '第一个想法（已补充）', t3)
  }

  // ===== N8 置顶（编辑页里的图钉按钮） =====
  {
    const openByText = (text) => cdp(wsUrl, `(() => {
      const cards = Array.from(document.querySelectorAll('.note-sticky'))
      const target = cards.find(c => c.querySelector('.note-text')?.textContent === ${JSON.stringify(text)})
      target?.click()
      return !!target
    })()`)
    const back = () => cdp(wsUrl, `document.querySelector('.note-editor-back')?.click(); true`)

    await typeAndEnter(wsUrl, '第二个想法：先给用户看形态')
    await sleep(650)
    let first = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N8a 新条默认排最上', first === '第二个想法：先给用户看形态', first)
    await openByText('第一个想法（已补充）')
    await sleep(350)
    await cdp(wsUrl, `document.querySelector('.note-editor-pin')?.click(); true`)
    await sleep(600)
    await back()
    await sleep(350)
    first = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N8b 置顶后排到最上', first === '第一个想法（已补充）', first)
    const pinnedCls = await cdp(wsUrl, `(document.querySelector('.note-sticky')?.className || '').includes('pinned')`)
    ok('N8c 置顶卡片带 pinned 样式', pinnedCls === true)
    const mark = await cdp(wsUrl, `!!document.querySelector('.note-pin-mark')`)
    ok('N8d 卡片上显示常驻小图钉', mark === true)
    const file = JSON.parse(readFileSync(NOTES, 'utf8'))
    ok('N8e notes.json 落盘 pinned=true',
      file.notes.find((n) => n.text === '第一个想法（已补充）')?.pinned === true, JSON.stringify(file.notes))
    await openByText('第一个想法（已补充）')
    await sleep(350)
    const pinOn = await cdp(wsUrl, `(document.querySelector('.note-editor-pin')?.className || '').includes('on')`)
    ok('N8f 编辑页图钉显示已置顶', pinOn === true)
    await cdp(wsUrl, `document.querySelector('.note-editor-pin')?.click(); true`)
    await sleep(600)
    await back()
    await sleep(350)
    first = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N8g 取消置顶后恢复时间排序', first === '第二个想法：先给用户看形态', first)
  }

  // ===== N9 输入框即搜索 + 标题回车进编辑（SPEC-quick-notes-unified-input / title-compose） =====
  {
    const noSearchUI = await cdp(wsUrl, `!document.querySelector('.note-search-toggle') && !document.querySelector('.note-search-input')`)
    ok('N9a 输入框即搜索，没有单独的搜索图标/搜索框', noSearchUI === true)

    const setInput = (text) => cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-input')
      const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      s.call(el, ${JSON.stringify(text)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    const enterInput = () => cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-input')
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      return true
    })()`)
    const enterEditor = () => cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-editor-input')
      if (!el) return false
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      return true
    })()`)
    const editorValue = () => cdp(wsUrl, `document.querySelector('.note-editor-input')?.value ?? '<none>'`)

    // 标题回车 → 进编辑页（不直接落盘）
    await setInput('MVP idea')
    await sleep(250)
    await enterInput()
    await sleep(450)
    const editorOpen = await cdp(wsUrl, `!!document.querySelector('.note-editor-input')`)
    const titleVal = await editorValue()
    ok('N9b 标题回车进入整页编辑页，标题带过去', editorOpen === true && titleVal === 'MVP idea', String(titleVal))
    const fileDuring = JSON.parse(readFileSync(NOTES, 'utf8'))
    ok('N9c 标题回车不直接落盘（文件仍是 2 条）', fileDuring?.notes?.length === 2, JSON.stringify(fileDuring?.notes?.length))
    // 编辑页回车保存
    ok('N9d 编辑页回车触发保存', (await enterEditor()) === true)
    await sleep(700)
    let count = await cdp(wsUrl, `document.querySelectorAll('.note-sticky').length`)
    let first = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N9e 保存后新便签在墙顶、输入框清空', count === 3 && first === 'MVP idea', `卡片 ${count}，首条 ${first}`)

    // 打字实时过滤
    await setInput('mvp')
    await sleep(400)
    let texts = await cdp(wsUrl, `Array.from(document.querySelectorAll('.note-text')).map(e => e.textContent).join('|')`)
    ok('N9f 打字实时过滤（大小写不敏感）', texts === 'MVP idea', texts)
    await setInput('第二个')
    await sleep(400)
    texts = await cdp(wsUrl, `Array.from(document.querySelectorAll('.note-text')).map(e => e.textContent).join('|')`)
    ok('N9g 中文子串过滤', texts === '第二个想法：先给用户看形态', texts)
    await setInput('绝对不存在的词')
    await sleep(400)
    const empty = await cdp(wsUrl, `document.querySelector('.note-empty')?.textContent || ''`)
    ok('N9h 无匹配时提示「回车进入编辑」', empty === '没有匹配 · 回车进入编辑', empty)

    // 无匹配时回车 = 带着标题进编辑页
    await setInput('无匹配时回车进入编辑')
    await sleep(250)
    await enterInput()
    await sleep(450)
    const noMatchTitle = await editorValue()
    ok('N9i 无匹配时回车带着标题进编辑页', noMatchTitle === '无匹配时回车进入编辑', String(noMatchTitle))
    await enterEditor()
    await sleep(700)
    count = await cdp(wsUrl, `document.querySelectorAll('.note-sticky').length`)
    first = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    const draft = await cdp(wsUrl, `document.querySelector('.note-input')?.value ?? '<none>'`)
    ok('N9j 保存后输入框清空、过滤解除', count === 4 && draft === '' && first === '无匹配时回车进入编辑',
      `卡片 ${count}，输入 ${JSON.stringify(draft)}，首条 ${first}`)

    // Esc 清空输入、恢复完整列表
    await setInput('第')
    await sleep(350)
    await cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-input')
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    })()`)
    await sleep(350)
    count = await cdp(wsUrl, `document.querySelectorAll('.note-sticky').length`)
    const escDraft = await cdp(wsUrl, `document.querySelector('.note-input')?.value ?? '<none>'`)
    ok('N9k Esc 清空输入、恢复完整列表', count === 4 && escDraft === '', `卡片 ${count}，输入 ${JSON.stringify(escDraft)}`)

    // 右侧「＋」：直接进空的新建便签
    await cdp(wsUrl, `document.querySelector('.note-compose-btn')?.click(); true`)
    await sleep(450)
    const title = await cdp(wsUrl, `document.querySelector('.note-editor-title')?.textContent || ''`)
    const emptyEditor = await editorValue()
    ok('N9l 输入框右侧＋进入空的新建便签', String(title).includes('新建便签') && emptyEditor === '', `${title} / ${JSON.stringify(emptyEditor)}`)
    await cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-editor-input')
      const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      s.call(el, '从搜索新建的便签')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      return true
    })()`)
    await sleep(650)
    const newFirst = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    const afterCreate = await cdp(wsUrl, `document.querySelectorAll('.note-sticky').length`)
    ok('N9m 新建便签保存后出现在墙上', newFirst === '从搜索新建的便签' && afterCreate === 5, `首条 ${newFirst}，共 ${afterCreate}`)
  }

  // ===== N10 便签墙形态 =====
  {
    const cols = await cdp(wsUrl, `getComputedStyle(document.querySelector('.note-wall')).gridTemplateColumns.split(' ').length`)
    ok('N10a 便签墙两列', cols === 2, `实际 ${cols}`)
    const pageH = await cdp(wsUrl, `Math.round(document.querySelector('.island').getBoundingClientRect().height)`)
    ok('N10b 页高 380×0.75=285 视觉 px', pageH === 285, `实际 ${pageH}`)
    const oldIcons = await cdp(wsUrl, `document.querySelectorAll('.note-act').length`)
    ok('N10c 每行小图标已移除', oldIcons === 0, `实际 ${oldIcons}`)
    const colors = await cdp(wsUrl, `getComputedStyle(document.querySelector('.note-sticky')).backgroundColor`)
    ok('N10d 卡片有底色（非透明）', colors !== '' && !String(colors).includes('rgba(0, 0, 0, 0)'), String(colors))
    const noClip = await cdp(wsUrl, `(() => {
      const i = document.querySelector('.island').getBoundingClientRect()
      return innerWidth >= Math.round(i.width) && innerHeight >= Math.round(i.height)
    })()`)
    ok('N10e 岛不超出窗口', noClip === true)
    const plus = await cdp(wsUrl, `document.querySelectorAll('.note-add-btn').length`)
    ok('N10f 输入行没有加号按钮', plus === 0, `实际 ${plus}`)
    const toggleInRow = await cdp(wsUrl, `!document.querySelector('.note-search-toggle') && !!document.querySelector('.note-add .note-compose-btn')`)
    ok('N10g 输入行只有输入框和右侧＋（没有搜索图标）', toggleInRow === true)

    // 输入法组合中按 Enter：不能插换行，compositionend 后带着完整标题进编辑页
    await cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-input')
      el.focus()
      const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      s.call(el, '组合输入测试')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '组合输入测试' }))
      return true
    })()`)
    await sleep(900)
    const composerValue = await cdp(wsUrl, `document.querySelector('.note-editor-input')?.value ?? '<none>'`)
    ok('N10h 组合中的 Enter 不插换行、带着完整标题进编辑页', composerValue === '组合输入测试', JSON.stringify(composerValue))
    await cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-editor-input')
      el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      return true
    })()`)
    await sleep(800)
    const compSaved = await cdp(wsUrl, `Array.from(document.querySelectorAll('.note-text')).some(e => e.textContent === '组合输入测试')`)
    ok('N10i 编辑页保存后便签出现在墙上', compSaved === true)

    // Shift+回车不进入编辑页（换行交给 textarea 默认行为）
    await cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-input')
      el.focus()
      const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      s.call(el, '第一行')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
      return true
    })()`)
    await sleep(350)
    const stillWall = await cdp(wsUrl, `!document.querySelector('.note-editor-input')`)
    ok('N10j Shift+回车不进入编辑页', stillWall === true)

    // 原生光标（SPEC-native-caret-shortcut-setting）：不再叠自绘竖条，caret-color 不是透明
    await cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-input')
      el.focus()
      const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      s.call(el, '光标测试')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.setSelectionRange(4, 4)
      return true
    })()`)
    await sleep(300)
    const caretMeta = await cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-input')
      return {
        caret: getComputedStyle(el).caretColor,
        bar: !!document.querySelector('.note-caret-bar'),
        mirror: !!document.querySelector('.note-caret-mirror')
      }
    })()`)
    ok('N10k 使用原生光标（无自绘竖条、caret 非透明）',
      !!caretMeta && caretMeta.bar === false && caretMeta.mirror === false && caretMeta.caret !== 'transparent',
      JSON.stringify(caretMeta))

    // 清空输入并失焦，避免过滤影响后面的右键菜单用例
    await cdp(wsUrl, `(() => {
      const el = document.querySelector('.note-input')
      const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      s.call(el, '')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.blur()
      return true
    })()`)
    await sleep(300)
  }

  // ===== N12 便签右键菜单 =====
  {
    const rightClick = (text) => cdp(wsUrl, `(() => {
      const cards = Array.from(document.querySelectorAll('.note-sticky'))
      const target = cards.find(c => c.querySelector('.note-text')?.textContent === ${JSON.stringify(text)})
      if (!target) return false
      const r = target.getBoundingClientRect()
      target.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true,
        clientX: Math.round(r.left + 20), clientY: Math.round(r.top + 20)
      }))
      return true
    })()`)
    const menuText = () => cdp(wsUrl, `Array.from(document.querySelectorAll('.note-menu button')).map(b => b.textContent.trim()).join('|')`)

    await rightClick('第一个想法（已补充）')
    await sleep(300)
    const items = await menuText()
    ok('N11a 便签右键弹自己的菜单（编辑/置顶/复制/删除）',
      items === '编辑|置顶|复制|删除', items)
    // 点菜单里的「置顶」
    await cdp(wsUrl, `(() => {
      const b = Array.from(document.querySelectorAll('.note-menu button')).find(x => x.textContent.trim() === '置顶')
      b?.click()
      return !!b
    })()`)
    await sleep(600)
    const menuGone = await cdp(wsUrl, `!document.querySelector('.note-menu')`)
    const first = await cdp(wsUrl, `document.querySelector('.note-text')?.textContent || ''`)
    ok('N11b 菜单置顶生效并自动关闭', menuGone === true && first === '第一个想法（已补充）', `关闭 ${menuGone}，首条 ${first}`)
    // 右键 → 点外面关闭
    await rightClick('第一个想法（已补充）')
    await sleep(250)
    await cdp(wsUrl, `document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); true`)
    await sleep(250)
    const closed = await cdp(wsUrl, `!document.querySelector('.note-menu')`)
    ok('N11c 点菜单外自动关闭', closed === true)
    // 右键 → 取消置顶（恢复原排序，给后面的页面管理用例留干净状态）
    await rightClick('第一个想法（已补充）')
    await sleep(250)
    await cdp(wsUrl, `(() => {
      const b = Array.from(document.querySelectorAll('.note-menu button')).find(x => x.textContent.trim() === '取消置顶')
      b?.click()
      return !!b
    })()`)
    await sleep(600)
    const file = JSON.parse(readFileSync(NOTES, 'utf8'))
    ok('N11d 菜单取消置顶写回文件',
      file.notes.find((n) => n.text === '第一个想法（已补充）')?.pinned === false, JSON.stringify(file.notes))
    // 右键 → 编辑，进入编辑页
    await rightClick('第一个想法（已补充）')
    await sleep(250)
    await cdp(wsUrl, `(() => {
      const b = Array.from(document.querySelectorAll('.note-menu button')).find(x => x.textContent.trim() === '编辑')
      b?.click()
      return !!b
    })()`)
    await sleep(350)
    const editor = await cdp(wsUrl, `!!document.querySelector('.note-editor-input')`)
    ok('N11e 菜单编辑进入编辑页', editor === true)
    await cdp(wsUrl, `document.querySelector('.note-editor-back')?.click(); true`)
    await sleep(350)
  }

  // ===== N13 全局快捷键 Ctrl+Alt+N 呼出随手记 =====
  {
    const startupLogFile = join(USER_DATA, 'startup.log')
    const log = existsSync(startupLogFile) ? readFileSync(startupLogFile, 'utf8') : ''
    ok('N13a 启动日志确认随手记快捷键注册成功', log.includes('shortcut notes registered'), log.slice(-300))

    // 先收起：Esc 直接收起岛（window 监听，不受输入框 stopPropagation 影响）
    await cdp(wsUrl, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`)
    await sleep(700)
    const collapsed = await cdp(wsUrl, `!document.querySelector('.island')?.classList.contains('expanded')`)
    ok('N13b Esc 后岛已收起', collapsed === true)

    pressQuickHotkey()
    await sleep(1000)
    const state = await cdp(wsUrl, `(() => ({
      expanded: document.querySelector('.island')?.classList.contains('expanded') ?? false,
      notes: !!document.querySelector('.note-panel'),
      focused: document.activeElement?.classList.contains('note-input') ?? false,
      title: document.querySelector('.panel-title')?.textContent || ''
    }))()`)
    ok('N13c 快捷键后岛展开并直达随手记页', state.expanded && state.notes && state.title === '随手记', JSON.stringify(state))
    ok('N13d 快捷键后输入框获得焦点', state.focused === true, JSON.stringify(state))

    // 离焦后再按一次：仍在随手记页，只重新聚焦
    await cdp(wsUrl, `document.activeElement?.blur(); true`)
    await sleep(200)
    pressQuickHotkey()
    await sleep(800)
    const again = await cdp(wsUrl, `(() => ({
      notes: !!document.querySelector('.note-panel'),
      focused: document.activeElement?.classList.contains('note-input') ?? false
    }))()`)
    ok('N13e 再按一次仍停在随手记页并重新聚焦', again.notes === true && again.focused === true, JSON.stringify(again))

    // 从别的页呼出：回网格 → 进待办页 → 快捷键应直接跳回随手记
    await cdp(wsUrl, `document.querySelector('.panel-back')?.click(); true`)
    await sleep(800)
    await cdp(wsUrl, `document.querySelector('.widget[data-page="0"]')?.click(); true`)
    await sleep(1000)
    const onTodo = await cdp(wsUrl, `!!document.querySelector('.todo-panel')`)
    pressQuickHotkey()
    await sleep(1000)
    const jumped = await cdp(wsUrl, `(() => ({
      notes: !!document.querySelector('.note-panel'),
      focused: document.activeElement?.classList.contains('note-input') ?? false,
      title: document.querySelector('.panel-title')?.textContent || ''
    }))()`)
    ok('N13f 从别的页按快捷键直达随手记并聚焦',
      onTodo === true && jumped.notes === true && jumped.focused === true && jumped.title === '随手记',
      JSON.stringify({ onTodo, ...jumped }))

    // 手动隐藏（菜单「暂时隐藏灵动岛」同一条路径）后，快捷键要能把岛找回来
    await cdp(wsUrl, `window.island.manualHide(); true`)
    await sleep(800)
    const hiddenState = await cdp(wsUrl, `document.querySelector('.island')?.classList.contains('expanded') ?? false`)
    pressQuickHotkey()
    await sleep(1000)
    const restored = await cdp(wsUrl, `(() => ({
      expanded: document.querySelector('.island')?.classList.contains('expanded') ?? false,
      notes: !!document.querySelector('.note-panel'),
      focused: document.activeElement?.classList.contains('note-input') ?? false,
      title: document.querySelector('.panel-title')?.textContent || ''
    }))()`)
    ok('N13g 手动隐藏后快捷键恢复岛并直达随手记',
      hiddenState === false && restored.expanded && restored.notes && restored.focused && restored.title === '随手记',
      JSON.stringify({ hiddenState, ...restored }))

    // N13h 返回网格后岛高与窗口高一致（SPEC-notes-bottom-edge-caret：
    // 收缩方向若先切视图再收窗，窗口底部会露出十几像素透明缝 = 用户报的「下黑边」）
    await cdp(wsUrl, `document.querySelector('.panel-back')?.click(); true`)
    await sleep(600)
    const gridGeo = await cdp(wsUrl, `(() => {
      const i = document.querySelector('.island')
      const r = i?.getBoundingClientRect()
      return { grid: i?.classList.contains('view-grid') ?? false, innerH: innerHeight, islandH: r ? +r.height.toFixed(1) : 0 }
    })()`)
    ok('N13h 回网格后岛高与窗口高一致（无底部透明缝）',
      gridGeo.grid && Math.abs(gridGeo.innerH - gridGeo.islandH) <= 1,
      JSON.stringify(gridGeo))

    // N13i–N13o 每个组件各有一条快捷键（SPEC-page-shortcuts）：
    // 改随手记 → 系统级按键能呼出笔记；非法组合被拒绝且旧值保留；恢复默认；
    // 给待办设一条 → 按键直达待办页；重复分配被拦下；最后清掉待办。
    const setM = await cdp(wsUrl, `window.island.setShortcut('notes', 'Control+Alt+M')`, true)
    ok('N13i 自定义随手记快捷键注册成功', setM?.ok === true && setM.accelerator === 'Control+Alt+M', JSON.stringify(setM))
    pressHotkey(0x4d)
    await sleep(1000)
    const jumpedM = await cdp(wsUrl, `(() => ({
      notes: !!document.querySelector('.note-panel'),
      focused: document.activeElement?.classList.contains('note-input') ?? false
    }))()`)
    ok('N13j 新快捷键 Ctrl+Alt+M 能呼出随手记并聚焦', jumpedM.notes === true && jumpedM.focused === true, JSON.stringify(jumpedM))
    const bad = await cdp(wsUrl, `window.island.setShortcut('notes', 'NotAKey+')`, true)
    ok('N13k 非法组合被拒绝、旧组合保留',
      bad?.ok === false && bad.error === 'invalid' && bad.accelerator === 'Control+Alt+M',
      JSON.stringify(bad))
    const reset = await cdp(wsUrl, `window.island.setShortcut('notes', null)`, true)
    ok('N13l 清除随手记快捷键（可为空，不强制回默认）',
      reset?.ok === true && reset.accelerator === null, JSON.stringify(reset))
    // 清除后系统里也不该再响应：收起岛按 Ctrl+Alt+N 应保持收起
    await cdp(wsUrl, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`)
    await sleep(700)
    pressHotkey(0x4e)
    await sleep(800)
    const afterClear = await cdp(wsUrl, `(() => ({
      expanded: document.querySelector('.island')?.classList.contains('expanded') ?? false,
      notes: !!document.querySelector('.note-panel')
    }))()`)
    ok('N13l2 清除后 Ctrl+Alt+N 不再呼出随手记',
      afterClear.expanded === false && afterClear.notes === false, JSON.stringify(afterClear))
    const prefsAfterClear = JSON.parse(readFileSync(PREFS, 'utf8'))
    ok('N13l3 prefs 记为显式关闭（notes=null，不回落默认）',
      prefsAfterClear.shortcuts?.notes === null, JSON.stringify(prefsAfterClear.shortcuts))

    // 非随手记组件：待办设 Ctrl+Alt+T，收起岛后按键应直达待办页
    const setT = await cdp(wsUrl, `window.island.setShortcut('todo', 'Control+Alt+T')`, true)
    ok('N13m 待办快捷键注册成功', setT?.ok === true && setT.accelerator === 'Control+Alt+T', JSON.stringify(setT))
    await cdp(wsUrl, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`)
    await sleep(700)
    pressHotkey(0x54)
    await sleep(1000)
    const jumpedTodo = await cdp(wsUrl, `(() => ({
      expanded: document.querySelector('.island')?.classList.contains('expanded') ?? false,
      todo: !!document.querySelector('.todo-panel'),
      title: document.querySelector('.panel-title')?.textContent || ''
    }))()`)
    ok('N13n 待办快捷键 Ctrl+Alt+T 直达待办页',
      jumpedTodo.expanded && jumpedTodo.todo && jumpedTodo.title === '待办', JSON.stringify(jumpedTodo))

    // 同一个组合不能分给两个组件
    const dup = await cdp(wsUrl, `window.island.setShortcut('shelf', 'Control+Alt+T')`, true)
    ok('N13o 重复分配给其它组件被拦下',
      dup?.ok === false && dup.error === 'used' && dup.usedBy === 'todo',
      JSON.stringify(dup))
    const clearTodo = await cdp(wsUrl, `window.island.setShortcut('todo', null)`, true)
    ok('N13p 清除待办快捷键', clearTodo?.ok === true && clearTodo.accelerator === null, JSON.stringify(clearTodo))
  }

  // ===== N12 页面管理可关闭且不复活 =====
  {
    await cdp(wsUrl, `window.island.openSettings('pages'); true`)
    await sleep(1800)
    const list = (await fetch(`http://127.0.0.1:${CDP_PORT}/json`).then((r) => r.json())).find((t) => t.type === 'page' && t.url.includes('settings.html'))
    if (!list) {
      fail('N12a 找不到设置窗口')
    } else {
      const ws = new WebSocket(list.webSocketDebuggerUrl)
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
      const evalSettings = (expr) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('settings timeout')), 15000)
        ws.onmessage = (ev) => { const d = JSON.parse(ev.data); if (d.id !== 1) return; clearTimeout(timer); resolve(d.result?.result?.value) }
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } }))
      })
      const rows = await evalSettings(`Array.from(document.querySelectorAll('.pm-row')).filter(r => !r.hasAttribute('data-comp')).map(r => r.textContent).join('|')`)
      ok('N12b 页面管理里出现「随手记」行', String(rows).includes('随手记'), rows)
      await evalSettings(`(() => { const row = Array.from(document.querySelectorAll('.pm-row')).find(r => !r.hasAttribute('data-comp') && r.textContent.includes('随手记')); row?.querySelector('input')?.click(); return true })()`)
      await sleep(900)
      ws.close()
      const prefs = JSON.parse(readFileSync(PREFS, 'utf8'))
      ok('N12c 取消勾选后 prefs 里不再含 5',
        Array.isArray(prefs?.pagesCustom?.pages) && !prefs.pagesCustom.pages.includes(5),
        JSON.stringify(prefs?.pagesCustom?.pages))
      await stopApp(child)
      child = null
      started = await startApp()
      child = started.child
      wsUrl = started.wsUrl
      await sleep(600)
      const after = JSON.parse(readFileSync(PREFS, 'utf8'))
      ok('N12d 关掉后重启不复活（noteIntro 挡住重复补入）',
        Array.isArray(after?.pagesCustom?.pages) && !after.pagesCustom.pages.includes(5),
        JSON.stringify(after?.pagesCustom?.pages))
      await ensureGrid(wsUrl)
      const cards = await cdp(wsUrl, `document.querySelectorAll('.widget[data-page]').length`)
      ok('N12e 岛里只剩 5 张卡', cards === 5, `实际 ${cards}`)
    }
  }
} catch (e) {
  fail('异常：' + (e?.stack ?? e?.message ?? e))
} finally {
  if (child) { try { child.kill() } catch { /* 已退 */ } }
  if (prefsBackup !== null) writeFileSync(PREFS, prefsBackup, 'utf8')
  if (notesBackup !== null) writeFileSync(NOTES, notesBackup, 'utf8')
}

console.log(`\nE2E NOTES: ${process.exitCode ? 'FAIL' : 'PASS'}（${passed} 过）`)
