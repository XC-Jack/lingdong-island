// e2e-preview-feedback.mjs：SPEC-preview-feedback-1 / -2 验证
//
// 覆盖（用户 2026-11-30 预览反馈第一轮 + 第二轮）：
//   P1 重复浮层：不再有说明小字；整行「结束日期」都可点，月历完整落在窗口内
//   P2 待办列表滚轮一次一行（不再按原生 delta≈100 跳过好几行）
//   P3 置物架大图标横条滚轮 / 两侧箭头一次一个图标；连续点右箭头不出现「点了没反应」
//   P4 设置里只剩一个「通知进岛」开关，无解释段落/副标题
//   P5 置物架容器不再画原生竖向滚动条（scrollbar-width:none，无滚动条占宽）
//   P6 网易云档位与两个歌词开关合并成同一张「音乐」卡
//   P7 版本号与更新状态/按钮合并成一行，常规卡片收进通知开关
//
// 用法：node scripts/e2e-preview-feedback.mjs（自动启动 electron，CDP 端口 9371）
// 数据全部落在 isolate-userdata 隔离目录；prefs/todos/schedule/shelf 跑完原样还原。
import { spawn, USER_DATA } from './isolate-userdata.mjs'
import { writeFileSync, readFileSync, existsSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const CDP_PORT = 9371
const PREFS_JSON = join(USER_DATA, 'prefs.json')
const TODOS_JSON = join(USER_DATA, 'todos.json')
const SCHEDULE_JSON = join(USER_DATA, 'schedule.json')
const SHELF_JSON = join(USER_DATA, 'shelf.json')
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

async function settle(wsUrl, expression, ms = 400) {
  await cdp(wsUrl, `new Promise(r=>setTimeout(r,${ms})).then(()=>true)`)
  return cdp(wsUrl, expression)
}

async function waitFor(fn, label, tries = 24) {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return
    await sleep(250)
  }
  throw new Error('FAIL: 超时未满足 ' + label)
}

/** 展开岛并切到指定页签（0 待办 / 1 置物架） */
async function openPage(wsUrl, dotIndex) {
  await cdp(
    wsUrl,
    `(document.querySelector('.island').click(), setTimeout(()=>document.querySelector('.widget[data-page="0"]')?.click(), 150), 1); 1`
  )
  await sleep(450)
  await cdp(wsUrl, `document.querySelectorAll('.dot')[${dotIndex}].click(); 1`)
  await sleep(500)
}

const main = async () => {
  const backups = [PREFS_JSON, TODOS_JSON, SCHEDULE_JSON, SHELF_JSON].map((f) => [
    f,
    existsSync(f) ? readFileSync(f, 'utf8') : null
  ])

  // 种子：12 条待办（列表可滚）、6 个真实文件（横条可滚）、固定 3 个页签
  const dir = mkdtempSync(join(tmpdir(), 'island-preview-feedback-'))
  const files = Array.from({ length: 6 }, (_, i) => {
    const p = join(dir, `文件${i + 1}.txt`)
    writeFileSync(p, 'x')
    return p
  })
  writeFileSync(
    TODOS_JSON,
    JSON.stringify(
      {
        todos: Array.from({ length: 12 }, (_, i) => ({
          id: `t${i + 1}`,
          text: `任务 ${i + 1}`,
          done: false,
          createdAt: Date.now() - (12 - i) * 1000
        }))
      },
      null,
      2
    ),
    'utf8'
  )
  writeFileSync(SCHEDULE_JSON, JSON.stringify({ items: [] }, null, 2), 'utf8')
  writeFileSync(
    SHELF_JSON,
    JSON.stringify(
      {
        items: files.map((p, i) => ({
          id: `s${i + 1}`,
          path: p,
          name: basename(p),
          size: 1,
          addedAt: Date.now() - i
        }))
      },
      null,
      2
    ),
    'utf8'
  )
  writeFileSync(
    PREFS_JSON,
    JSON.stringify({ pagesCustom: { pages: [0, 1, 2] }, shelfView: 'lg' }, null, 2),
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
    const ws = await connect()
    await sleep(1500)

    // ---------- P1：重复「结束日期」月历完整显示 ----------
    await openPage(ws, 0)
    await cdp(ws, `document.querySelector('.todo-repeat-btn').click(); 1`)
    await settle(ws, `1`, 250)
    await cdp(ws, `document.querySelector('[data-repeat-opt="weekly"]').click(); 1`)
    await settle(ws, `1`, 250)
    const p1text = await cdp(
      ws,
      `(()=>{
        const row=document.querySelector('[data-repeat-until]');
        const box=row?.getBoundingClientRect();
        const parent=row?.parentElement?.getBoundingClientRect();
        return {
          untilLabel: [...document.querySelectorAll('.repeat-pop-until span')].map(e=>e.textContent).join(''),
          hint: document.querySelector('.repeat-pop-hint')?.textContent ?? null,
          tag: row?.tagName ?? null,
          widthRatio: box && parent ? box.width / parent.width : null,
          title: row?.getAttribute('title') ?? null
        };
      })()`
    )
    console.log('[P1] 文案:', JSON.stringify(p1text))
    assert(String(p1text.untilLabel).includes('结束日期'), '行标签应为「结束日期」')
    assert(p1text.hint === null, '重复浮层不应再有说明小字，实际 ' + JSON.stringify(p1text.hint))
    assert(p1text.tag === 'BUTTON', '「结束日期」整行应是按钮，实际 ' + p1text.tag)
    assert(p1text.widthRatio > 0.95, '按钮应铺满整行，实际宽度占比 ' + p1text.widthRatio)
    assert(String(p1text.title).includes('不限则一直重复'), '结束日期按钮应有说明 tooltip')

    // 点行内文字（不是按钮边缘）也应打开日历——验证整行可点
    await cdp(ws, `document.querySelector('.repeat-pop-until span').click(); 1`)
    const p1 = await settle(
      ws,
      `(()=>{
        const p=document.querySelector('.todo-repeat-pop');
        const cal=p?.querySelector('.cal');
        const days=[...p.querySelectorAll('.cal-day')].filter(Boolean);
        const last=days[days.length-1]?.getBoundingClientRect();
        const pr=p?.getBoundingClientRect();
        return {
          innerH: innerHeight,
          popBottom: pr?.bottom ?? null,
          calBottom: cal?.getBoundingClientRect().bottom ?? null,
          lastDayBottom: last?.bottom ?? null,
          lastDayText: days[days.length-1]?.textContent?.trim() ?? null
        };
      })()`,
      400
    )
    console.log('[P1] 结束日期浮层:', JSON.stringify(p1))
    assert(p1.popBottom !== null, '结束日期浮层应存在')
    assert(p1.popBottom <= p1.innerH + 0.5, `浮层不应超出窗口：bottom=${p1.popBottom} innerH=${p1.innerH}`)
    assert(p1.calBottom <= p1.innerH + 0.5, `月历不应超出窗口：bottom=${p1.calBottom} innerH=${p1.innerH}`)
    // 收起浮层，避免挡住后面的列表操作
    await cdp(ws, `document.querySelector('.todo-repeat-btn').click(); 1`)
    await settle(ws, `1`, 200)

    // ---------- P2：待办列表滚轮一次一行 ----------
    const p2a = await cdp(
      ws,
      `(()=>{
        const el=document.querySelector('.todo-list');
        el.scrollTop=0;
        const row=el.querySelector('.todo-item');
        const before=el.scrollTop;
        el.dispatchEvent(new WheelEvent('wheel',{deltaY:100,bubbles:true,cancelable:true}));
        return {
          before,
          after: el.scrollTop,
          rowH: row?.offsetHeight ?? null,
          scrollable: el.scrollHeight-el.clientHeight
        };
      })()`
    )
    console.log('[P2] 待办列表滚轮:', JSON.stringify(p2a))
    assert(p2a.scrollable > 1, '种子待办应让列表可滚动')
    assert(p2a.after > p2a.before, '滚轮应向下滚动')
    const p2step = p2a.after - p2a.before
    assert(p2step <= (p2a.rowH ?? 40) + 10, `一次应只滚一行：step=${p2step} rowH=${p2a.rowH}`)
    assert(p2step < 70, `不应沿用原生 delta≈100：step=${p2step}`)

    // 再滚一格，仍是一行
    const p2b = await cdp(
      ws,
      `(()=>{
        const el=document.querySelector('.todo-list');
        const before=el.scrollTop;
        el.dispatchEvent(new WheelEvent('wheel',{deltaY:100,bubbles:true,cancelable:true}));
        return { before, after: el.scrollTop };
      })()`
    )
    console.log('[P2b] 第二次滚轮:', JSON.stringify(p2b))
    assert(Math.abs(p2b.after - p2b.before - p2step) <= 1, '第二次滚动步长应一致')

    // ---------- P3：置物架横条滚轮 / 箭头一次一个图标 ----------
    await openPage(ws, 1)
    const p3 = await settle(
      ws,
      `(()=>{
        const st=document.querySelector('.shelf-strip');
        const cell=st?.querySelector('.shelf-cell');
        st.scrollLeft=0;
        const before=st.scrollLeft;
        st.dispatchEvent(new WheelEvent('wheel',{deltaY:100,bubbles:true,cancelable:true}));
        return {
          before,
          after: st.scrollLeft,
          cellW: cell?.offsetWidth ?? null,
          scrollable: st.scrollWidth-st.clientWidth,
          cells: st.querySelectorAll('.shelf-cell').length
        };
      })()`,
      500
    )
    console.log('[P3] 置物架横滚:', JSON.stringify(p3))
    assert(p3.scrollable > 1, '6 个格子应让横条可滚动')
    const p3step = p3.after - p3.before
    assert(p3step > 40, '滚轮应确实滚动')
    assert(
      Math.abs(p3step - ((p3.cellW ?? 84) + 8)) <= 3,
      `一次应只滚一个格子 + 间距：step=${p3step} cellW=${p3.cellW}`
    )

    // 箭头也按一格滚
    await cdp(ws, `(()=>{const st=document.querySelector('.shelf-strip'); st.scrollLeft=0; return 1})()`)
    await cdp(ws, `document.querySelector('.shelf-scroll-arrow.right').click(); 1`)
    const p3b = await settle(
      ws,
      `(()=>({ left: document.querySelector('.shelf-strip').scrollLeft }))()`,
      500
    )
    console.log('[P3b] 箭头滚动:', JSON.stringify(p3b))
    assert(
      Math.abs(p3b.left - ((p3.cellW ?? 84) + 8)) <= 3,
      `箭头一次也应只滚一格：left=${p3b.left} cellW=${p3.cellW}`
    )

    // 连续点右箭头：每次都必须前进，最后一下到顶后循环回 0，不能有「点了没反应」
    await cdp(ws, `document.querySelector('.shelf-strip').scrollLeft=0; 1`)
    const p3c = []
    for (let i = 0; i < 4; i++) {
      await cdp(ws, `document.querySelector('.shelf-scroll-arrow.right').click(); 1`)
      await sleep(60)
      p3c.push(await cdp(ws, `document.querySelector('.shelf-strip').scrollLeft`))
    }
    console.log('[P3c] 连续点右箭头:', JSON.stringify(p3c))
    const p3stepW = (p3.cellW ?? 84) + 8
    assert(Math.abs(p3c[0] - p3stepW) <= 3, `第 1 下应滚一格：${p3c[0]}`)
    assert(Math.abs(p3c[1] - p3stepW * 2) <= 3, `第 2 下应滚两格：${p3c[1]}`)
    assert(Math.abs(p3c[2] - p3.scrollable) <= 3, `第 3 下应直接到顶：${p3c[2]} max=${p3.scrollable}`)
    assert(p3c[3] <= 1, `第 4 下应循环回开头：${p3c[3]}`)
    for (let i = 1; i < p3c.length; i++) {
      assert(Math.abs(p3c[i] - p3c[i - 1]) > 1, `每次点击都应前进（第 ${i + 1} 下没动）`)
    }

    // ---------- P4：通知只有一个总开关，不再按应用分行 ----------
    await cdp(ws, `window.island.openSettings('general'); 1`)
    const settingsWs = await connect('settings.html')
    await waitFor(
      async () => (await cdp(settingsWs, `!!document.querySelector('[data-notify-in-island]')`)) === true,
      '设置页出现通知总开关'
    )
    const p4 = await cdp(
      settingsWs,
      `(()=>{
        const card=[...document.querySelectorAll('.set-card')].find(c=>c.querySelector('[data-notify-in-island]'));
        const row=card?.querySelector('[data-notify-in-island]')?.closest('.set-row');
        return {
          switchCount: document.querySelectorAll('[data-notify-in-island]').length,
          perAppRows: document.querySelectorAll('[data-muted-app]').length,
          label: row?.querySelector('.set-label')?.textContent ?? null,
          note: row?.querySelector('.set-note')?.textContent ?? null,
          hint: row?.querySelector('.set-hint')?.textContent ?? null,
          labels: [...(card?.querySelectorAll('.set-label')??[])].map(e=>e.textContent),
          checked: card?.querySelector('[data-notify-in-island]')?.getAttribute('aria-checked') ?? null
        };
      })()`
    )
    console.log('[P4] 通知设置:', JSON.stringify(p4))
    assert(p4.switchCount === 1, '应只有一个通知总开关，实际 ' + p4.switchCount)
    assert(p4.perAppRows === 0, '不应再按应用分行，实际 ' + p4.perAppRows + ' 行')
    assert(p4.label === '通知', '开关标签应就叫「通知」，实际 ' + p4.label)
    assert(
      p4.labels[0] === '通知' && String(p4.labels[1]).includes('开机自启'),
      '通知应在开机自启上面，实际顺序：' + JSON.stringify(p4.labels)
    )
    assert(p4.note === null, '通知卡片不应再有解释段落，实际 ' + JSON.stringify(p4.note))
    assert(p4.hint === null, '通知行不应再有副标题，实际 ' + JSON.stringify(p4.hint))
    assert(
      p4.labels.some((t) => String(t).includes('数据备份')),
      '通知开关应与常规其它项在同一张卡，实际行：' + JSON.stringify(p4.labels)
    )
    assert(p4.checked === 'true', '总开关默认应为开，实际 ' + p4.checked)

    // 关掉后通知列表为空；再打开恢复
    await cdp(settingsWs, `document.querySelector('[data-notify-in-island]').click(); 1`)
    await sleep(400)
    const p4off = await cdp(ws, `window.island.notifyList()`)
    assert(p4off.enabled === false && (p4off.items ?? []).length === 0, '关掉后通知列表应为空')
    await cdp(ws, `window.island.prefsSet({ notifyInIsland: true }); 1`)
    await sleep(300)
    const p4on = await cdp(ws, `window.island.notifyList()`)
    assert(p4on.enabled === true, '重新打开后通知应恢复进岛')

    // ---------- P7：版本与更新合并成一行 ----------
    await waitFor(
      async () =>
        (await cdp(
          settingsWs,
          `(()=>{const r=document.querySelector('.set-row-update .set-label');return !!r && /\\d+\\.\\d+\\.\\d+/.test(r.textContent)})()`
        )) === true,
      '版本号加载到更新行'
    )
    const p7 = await cdp(
      settingsWs,
      `(()=>{
        const labels=[...document.querySelectorAll('.set-label')].map(e=>e.textContent??'');
        const upd=document.querySelector('.set-row-update');
        const ctl=upd?.querySelector('.set-update-ctl');
        return {
          versionRows: labels.filter(t=>t.includes('版本')),
          updateOnlyRows: labels.filter(t=>t.trim()==='更新').length,
          sameRowHasCtl: !!ctl,
          ctlButtons: ctl?.querySelectorAll('button').length ?? 0
        };
      })()`
    )
    console.log('[P7] 版本/更新行:', JSON.stringify(p7))
    assert(p7.versionRows.length === 1, '版本号应只出现一行，实际 ' + p7.versionRows.length)
    assert(/\d+\.\d+\.\d+/.test(p7.versionRows[0]), '版本行应带版本号，实际 ' + p7.versionRows[0])
    assert(p7.updateOnlyRows === 0, '不应再有单独的「更新」行，实际 ' + p7.updateOnlyRows)
    assert(p7.sameRowHasCtl, '更新按钮应和版本号在同一行')
    assert(p7.ctlButtons >= 1, '更新行应有检查更新按钮')

    // ---------- P6：音乐相关设置合并成一张卡 ----------
    const p6 = await cdp(
      settingsWs,
      `(()=>{
        const btn=document.querySelector('[data-cdp-mode]');
        const card=btn?.closest('.set-card');
        const controls=[...document.querySelectorAll('[data-cdp-mode]')];
        const cards=new Set(controls.map(b=>b.closest('.set-card')));
        return {
          head: card?.querySelector('.pet-set-head')?.textContent ?? null,
          cards: cards.size,
          modes: controls.length,
          rows: [...(card?.querySelectorAll('.set-row')??[])].map(r=>r.querySelector('.set-label')?.textContent ?? '')
        };
      })()`
    )
    console.log('[P6] 音乐设置卡:', JSON.stringify(p6))
    assert(p6.cards === 1, '网易云档位与两个歌词开关应在同一张卡，实际 ' + p6.cards + ' 张')
    assert(String(p6.head).includes('音乐'), '合并后的卡片标题应为「音乐」，实际 ' + p6.head)
    assert(p6.modes === 3, '网易云后台控制应仍有三个档位，实际 ' + p6.modes)
    assert(p6.rows.length === 2, '同一张卡里应有两个歌词开关，实际 ' + p6.rows.length)
    assert(p6.rows.some((t) => t.includes('桌面歌词')), '应含「点词第二下打开桌面歌词」')
    assert(p6.rows.some((t) => t.includes('收起胶囊')), '应含「收起胶囊显示歌词」')

    // ---------- P5：置物架不画原生竖向滚动条 ----------
    await openPage(ws, 1)
    const p5 = await settle(
      ws,
      `(()=>{
        const el=document.querySelector('.shelf-drop');
        const cs=getComputedStyle(el);
        return {
          scrollbarWidth: cs.scrollbarWidth,
          gutterW: el.offsetWidth - el.clientWidth,
          scrollable: el.scrollHeight - el.clientHeight
        };
      })()`,
      400
    )
    console.log('[P5] 置物架滚动条:', JSON.stringify(p5))
    assert(p5.scrollbarWidth === 'none', '置物架容器不应显示滚动条，实际 scrollbar-width=' + p5.scrollbarWidth)
    assert(p5.gutterW < 1, '滚动条不应占宽，实际 ' + p5.gutterW + 'px')

    console.log('E2E PREVIEW-FEEDBACK PASS')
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
    for (const [f, raw] of backups) {
      try {
        if (raw !== null) writeFileSync(f, raw, 'utf8')
        else if (existsSync(f)) rmSync(f, { force: true })
      } catch {
        /* 还原失败不掩盖测试结果 */
      }
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e?.message ?? e)
    process.exit(1)
  })
