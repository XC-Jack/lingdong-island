// e2e-shelf-batch.mjs：验证 SPEC-shelf-batch「置物架多选批量移除」
// 覆盖：①普通模式有「选择」、没有勾选框、单条 × 可见
//      ②进入选择模式：每项出现勾选框、工具栏变「已选 N 个 / 移除所选 / 取消」、清空与单条 × 隐藏
//      ③勾选与点条目本体都能切换选中，计数同步 ④「移除所选」二次确认，第一次不删、第二次才删
//      ⑤只移出架子不删磁盘文件 ⑥取消不删数据 ⑦大图标视图同样可选、拖动被禁用
//      ⑧IPC 对非法/重复/空 id 安全 ⑨架子上没东西时自动退出选择模式
// 用法：node scripts/e2e-shelf-batch.mjs（自动启动 electron，CDP 端口 9351；Node 22+ 自带全局 WebSocket）
// 数据全部落在 isolate-userdata 的隔离目录；shelf.json / prefs.json 跑完原样还原。
import { spawn, USER_DATA } from './isolate-userdata.mjs'
import { writeFileSync, readFileSync, existsSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const CDP_PORT = 9351
const SHELF_JSON = join(USER_DATA, 'shelf.json')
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

/** 等 React 状态落定再求值 */
async function settle(wsUrl, expression, ms = 400) {
  await cdp(wsUrl, `new Promise(r=>setTimeout(r,${ms})).then(()=>true)`)
  return cdp(wsUrl, expression)
}

/** 展开岛并切到置物架页（第 2 页，索引 1） */
async function openShelf(wsUrl) {
  await cdp(
    wsUrl,
    `(document.querySelector('.island').click(), setTimeout(()=>document.querySelector('.widget[data-page="0"]')?.click(), 150), 1); 1`
  )
  await sleep(450)
  await cdp(wsUrl, `document.querySelectorAll('.dot')[1].click(); 1`)
  await sleep(500)
}

function readShelf() {
  try {
    return JSON.parse(readFileSync(SHELF_JSON, 'utf8'))
  } catch {
    return { items: [] }
  }
}

const main = async () => {
  // 隔离目录里的旧文件先备份，跑完还原（避免污染其它 e2e）
  const shelfBackup = existsSync(SHELF_JSON) ? readFileSync(SHELF_JSON, 'utf8') : null
  const prefsBackup = existsSync(PREFS_JSON) ? readFileSync(PREFS_JSON, 'utf8') : null

  // 准备：三个真实存在的文件 + 三条架子记录；固定列表视图、固定三个页签（置物架在索引 1）
  const dir = mkdtempSync(join(tmpdir(), 'island-shelf-batch-'))
  const names = ['甲.txt', '乙.txt', '丙.txt']
  const paths = names.map((n) => join(dir, n))
  paths.forEach((p) => writeFileSync(p, 'x'))
  const items = names.map((n, i) => ({
    id: `t${i + 1}`,
    path: paths[i],
    name: basename(paths[i]),
    size: 1,
    addedAt: Date.now() - i
  }))
  writeFileSync(SHELF_JSON, JSON.stringify({ items }, null, 2), 'utf8')
  writeFileSync(
    PREFS_JSON,
    JSON.stringify({ shelfView: 'list', pagesCustom: { pages: [0, 1, 2] } }, null, 2),
    'utf8'
  )

  const child = spawn(
    join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    ['.', `--remote-debugging-port=${CDP_PORT}`],
    {
      cwd: ROOT,
      env: (() => {
        const e = { ...process.env }
        delete e.ELECTRON_RUN_AS_NODE
        return e
      })(),
      stdio: 'ignore'
    }
  )
  let exited = false
  child.on('exit', () => {
    exited = true
  })

  try {
    const wsUrl = await connect()
    await sleep(1500)
    await openShelf(wsUrl)

    // ---------- B1：普通模式：有「选择」，无勾选框，单条 × 可见 ----------
    const b1 = await settle(wsUrl, `(()=>({
      rows: document.querySelectorAll('.shelf-item').length,
      checks: document.querySelectorAll('.shelf-check').length,
      selectBtn: document.querySelector('[data-shelf-select-start]')?.textContent ?? null,
      selectDisabled: document.querySelector('[data-shelf-select-start]')?.disabled ?? null,
      singleX: document.querySelectorAll('[data-shelf-remove-one]').length,
      count: document.querySelector('.shelf-count')?.textContent ?? null
    }))()`)
    console.log('[B1] 普通模式:', JSON.stringify(b1))
    assert(b1.rows === 3, `应有 3 行，实际 ${b1.rows}`)
    assert(b1.checks === 0, '普通模式不应出现勾选框')
    assert(String(b1.selectBtn).includes('选择'), '工具栏应有「选择」按钮')
    assert(b1.selectDisabled === false, '有内容时「选择」应可用')
    assert(b1.singleX === 3, '普通模式单条 × 应可见')
    assert(String(b1.count).includes('3 个文件'), `计数应为「3 个文件」，实际 ${b1.count}`)

    // ---------- B2：进入选择模式 ----------
    await cdp(wsUrl, `document.querySelector('[data-shelf-select-start]').click(); 1`)
    const b2 = await settle(wsUrl, `(()=>({
      checks: document.querySelectorAll('.shelf-check').length,
      count: document.querySelector('.shelf-count')?.textContent ?? null,
      removeText: document.querySelector('[data-shelf-remove-selected]')?.textContent ?? null,
      removeDisabled: document.querySelector('[data-shelf-remove-selected]')?.disabled ?? null,
      cancel: !!document.querySelector('[data-shelf-select-cancel]'),
      clearBtns: document.querySelectorAll('.shelf-toolbar .todo-del').length,
      singleX: document.querySelectorAll('[data-shelf-remove-one]').length,
      draggable: [...document.querySelectorAll('.shelf-item')].map(el=>el.getAttribute('draggable'))
    }))()`)
    console.log('[B2] 选择模式:', JSON.stringify(b2))
    assert(b2.checks === 3, '每条都应出现勾选框')
    assert(String(b2.count).includes('已选 0 个'), `计数应为「已选 0 个」，实际 ${b2.count}`)
    assert(String(b2.removeText).includes('移除所选'), '应有「移除所选」')
    assert(b2.removeDisabled === true, '未选中时「移除所选」应禁用')
    assert(b2.cancel === true, '应有「取消」')
    assert(b2.clearBtns === 0, '选择模式下不应显示清空按钮')
    assert(b2.singleX === 0, '选择模式下不应显示单条 ×')
    assert(b2.draggable.every((d) => d === 'false'), '选择模式下条目应不可拖动')

    // ---------- B3：勾选 2 个，点条目本体也能切换 ----------
    const b3 = await settle(
      wsUrl,
      `(()=>{
        const cs = [...document.querySelectorAll('.shelf-check')];
        cs[0].click(); cs[2].click();
        const names = [...document.querySelectorAll('.shelf-name')];
        names[1].click(); names[1].click();
        return new Promise(r=>setTimeout(()=>r({
          count: document.querySelector('.shelf-count')?.textContent ?? null,
          sel: document.querySelectorAll('.shelf-item.sel').length,
          on: document.querySelectorAll('.shelf-check.on').length,
          removeDisabled: document.querySelector('[data-shelf-remove-selected]')?.disabled ?? null,
          names: [...document.querySelectorAll('.shelf-item.sel .shelf-name')].map(e=>e.textContent)
        }), 200));
      })()`,
      200
    )
    console.log('[B3] 勾选后:', JSON.stringify(b3))
    assert(String(b3.count).includes('已选 2 个'), `计数应为「已选 2 个」，实际 ${b3.count}`)
    assert(b3.sel === 2 && b3.on === 2, '应有 2 条处于选中态')
    assert(b3.removeDisabled === false, '选中后「移除所选」应可用')
    assert(b3.names.join(',') === '甲.txt,丙.txt', `选中的应是甲/丙，实际 ${b3.names.join(',')}`)

    // ---------- B4：二次确认，第一次点不删 ----------
    await cdp(wsUrl, `document.querySelector('[data-shelf-remove-selected]').click(); 1`)
    const b4 = await settle(
      wsUrl,
      `(()=>({ text: document.querySelector('[data-shelf-remove-selected]')?.textContent ?? null }))()`
    )
    console.log('[B4] 第一次点:', JSON.stringify(b4), 'shelf.json 条数:', readShelf().items.length)
    assert(String(b4.text).includes('确认移除'), `第一次点应变成确认态，实际 ${b4.text}`)
    assert(readShelf().items.length === 3, '第一次点不应删除数据')

    // ---------- B5：第二次点才真正移除，退出选择模式 ----------
    await cdp(wsUrl, `document.querySelector('[data-shelf-remove-selected]').click(); 1`)
    const b5 = await settle(
      wsUrl,
      `(()=>({
        rows: document.querySelectorAll('.shelf-item').length,
        checks: document.querySelectorAll('.shelf-check').length,
        count: document.querySelector('.shelf-count')?.textContent ?? null,
        names: [...document.querySelectorAll('.shelf-name')].map(e=>e.textContent),
        selectBtn: !!document.querySelector('[data-shelf-select-start]')
      }))()`,
      600
    )
    const disk5 = readShelf()
    console.log('[B5] 确认移除后:', JSON.stringify(b5), 'shelf.json:', JSON.stringify(disk5.items.map((x) => x.name)))
    assert(b5.rows === 1 && b5.checks === 0, '应只剩 1 行且退出选择模式')
    assert(String(b5.count).includes('1 个文件'), `计数应回到「1 个文件」，实际 ${b5.count}`)
    assert(b5.names.join(',') === '乙.txt', `剩下的应是乙.txt，实际 ${b5.names.join(',')}`)
    assert(b5.selectBtn === true, '应回到普通模式工具栏')
    assert(disk5.items.length === 1 && disk5.items[0].id === 't2', 'shelf.json 应只剩 t2')
    assert(paths.every((p) => existsSync(p)), '只移出架子，磁盘文件必须都还在')

    // ---------- B6：取消不删数据 ----------
    await cdp(wsUrl, `document.querySelector('[data-shelf-select-start]').click(); 1`)
    await settle(wsUrl, `(document.querySelector('.shelf-check').click(), 1)`, 200)
    await cdp(wsUrl, `document.querySelector('[data-shelf-select-cancel]').click(); 1`)
    const b6 = await settle(
      wsUrl,
      `(()=>({ checks: document.querySelectorAll('.shelf-check').length, rows: document.querySelectorAll('.shelf-item').length }))()`,
      300
    )
    console.log('[B6] 取消后:', JSON.stringify(b6), 'shelf.json 条数:', readShelf().items.length)
    assert(b6.checks === 0 && b6.rows === 1, '取消应退出选择模式且条目不变')
    assert(readShelf().items.length === 1, '取消不应删除数据')

    // ---------- B7：大图标视图同样可选，且不显示单条 × ----------
    await cdp(wsUrl, `document.querySelector('.shelf-view-btn').click(); 1`)
    await settle(wsUrl, `(() => document.querySelector('.shelf-drop').classList.contains('lg'))()`, 500)
    await cdp(wsUrl, `document.querySelector('[data-shelf-select-start]').click(); 1`)
    const b7 = await settle(
      wsUrl,
      `(()=>{
        const check = document.querySelector('.shelf-cell-check');
        const delBefore = document.querySelectorAll('.shelf-cell-del').length;
        check?.click();
        return new Promise(r=>setTimeout(()=>r({
          checks: document.querySelectorAll('.shelf-cell-check').length,
          delBefore,
          sel: document.querySelectorAll('.shelf-cell.sel').length,
          count: document.querySelector('.shelf-count')?.textContent ?? null,
          bodyCursor: getComputedStyle(document.querySelector('.shelf-cell-body')).cursor
        }), 150));
      })()`,
      300
    )
    console.log('[B7] 大图标选择模式:', JSON.stringify(b7))
    assert(b7.checks === 1, '大图标视图应出现勾选框')
    assert(b7.delBefore === 0, '选择模式下不应显示大图标单条 ×')
    assert(b7.sel === 1, '点勾选框后格子应选中')
    assert(String(b7.count).includes('已选 1 个'), `计数应为「已选 1 个」，实际 ${b7.count}`)

    // 点格子本体也能切换取消
    await cdp(wsUrl, `document.querySelector('.shelf-cell-body').click(); 1`)
    const b7b = await settle(
      wsUrl,
      `(()=>({ sel: document.querySelectorAll('.shelf-cell.sel').length }))()`,
      200
    )
    console.log('[B7b] 点格子本体后的选中数:', JSON.stringify(b7b))
    assert(b7b.sel === 0, '再点格子本体应取消选中')

    // ---------- B8：IPC 对非法/重复/空 id 安全 ----------
    const b8 = await cdp(
      wsUrl,
      `(async()=>{
        const before = (await window.island.shelfList()).length;
        const r1 = (await window.island.shelfRemoveMany([123, null, '', 'nope', 'nope'])).length;
        const r2 = (await window.island.shelfRemoveMany('x')).length;
        const r3 = (await window.island.shelfRemoveMany([])).length;
        return { before, r1, r2, r3 };
      })()`
    )
    console.log('[B8] 非法 id:', JSON.stringify(b8), 'shelf.json 条数:', readShelf().items.length)
    assert(b8.before === 1 && b8.r1 === 1 && b8.r2 === 1 && b8.r3 === 1, '非法 id 不应改变列表')
    assert(readShelf().items.length === 1, '非法调用不应写盘')

    // ---------- B9：架子上没东西时自动退出选择模式 ----------
    const b9 = await settle(
      wsUrl,
      `(async()=>{
        await window.island.shelfClear();
        window.island.emitShelfAdded(await window.island.shelfList());
        await new Promise(r=>setTimeout(r,250));
        return {
          checks: document.querySelectorAll('.shelf-cell-check').length,
          selectBtnDisabled: document.querySelector('[data-shelf-select-start]')?.disabled ?? null,
          hint: !!document.querySelector('.shelf-drop-hint')
        };
      })()`,
      400
    )
    console.log('[B9] 清空后:', JSON.stringify(b9))
    assert(b9.checks === 0, '清空后应自动退出选择模式')
    assert(b9.selectBtnDisabled === true, '空架子「选择」应禁用')
    assert(b9.hint === true, '空架子应显示拖入提示')

    console.log('E2E SHELF-BATCH PASS')
  } finally {
    if (!exited) {
      try {
        child.kill()
      } catch {
        /* 已退出 */
      }
    }
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* 临时文件删不掉不影响 */
    }
    try {
      if (shelfBackup === null) {
        if (existsSync(SHELF_JSON)) rmSync(SHELF_JSON, { force: true })
      } else {
        writeFileSync(SHELF_JSON, shelfBackup, 'utf8')
      }
    } catch {
      /* 还原失败不掩盖测试结果 */
    }
    try {
      if (prefsBackup === null) {
        if (existsSync(PREFS_JSON)) rmSync(PREFS_JSON, { force: true })
      } else {
        writeFileSync(PREFS_JSON, prefsBackup, 'utf8')
      }
    } catch {
      /* 同上 */
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e?.message ?? e)
    process.exit(1)
  })
