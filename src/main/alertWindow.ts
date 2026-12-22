import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'

/**
 * 闹钟式提醒小窗（SPEC-focus-alarm-alert，2026-12-19）。
 *
 * 一个置顶无边框深色小窗，在主显示器工作区居中显示待确认提醒；
 * 只要还有提醒没点掉就一直显示，队列清空后隐藏（不销毁，下次复用）。
 * 响铃由渲染层（renderer/alert）用 Web Audio 合成，本模块只管窗口。
 *
 * 单例：第一次出现时创建；隐藏时不销毁，避免反复建窗。
 * `ISLAND_NO_FOCUS_ALERT=1`（e2e 隔离用）：队列照常维护，但不创建 / 显示窗口。
 */
const ALERT_W = 400
/**
 * 1 条提醒时的窗口高度（标题栏 + 一条 + 内边距）；每多一条加 ALERT_H_PER_ITEM。
 * 2026-12-22（SPEC-focus-alert-restart）：每条改为「文字在上、两个按钮在下」，
 * 单条高度约 100，故基准与增量同步调高。
 */
const ALERT_H_BASE = 184
const ALERT_H_PER_ITEM = 114
const ALERT_H_MAX = 620

let win: BrowserWindow | null = null
let currentCount = 0
/** 退出应用时置 true：放行 close 拦截，让窗口真正销毁 */
let forceClose = false
/** 窗口还在加载时先把「要显示」记下来，加载完再执行 */
let pendingShow = false

function alertWindowHeight(count: number): number {
  return Math.min(ALERT_H_MAX, ALERT_H_BASE + Math.max(0, count - 1) * ALERT_H_PER_ITEM)
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: ALERT_W,
    height: alertWindowHeight(1),
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    show: false,
    title: '灵动岛提醒',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // 响铃不需要用户先点一下页面（Web Audio 自动播放策略）
      autoplayPolicy: 'no-user-gesture-required'
    }
  })
  w.setAlwaysOnTop(true, 'screen-saver')
  // 闹钟式提醒：还没点完就不能被关掉；退出应用由 closeAlertWindow 直接销毁
  w.on('close', (e) => {
    if (forceClose) return
    if (currentCount > 0) {
      e.preventDefault()
      if (!w.isDestroyed()) {
        w.show()
        w.moveTop()
      }
    }
  })
  w.on('closed', () => {
    win = null
    pendingShow = false
  })
  w.webContents.on('did-finish-load', () => {
    if (pendingShow && win && !win.isDestroyed()) {
      pendingShow = false
      present(win)
    }
  })
  if (process.env['ELECTRON_RENDERER_URL']) {
    void w.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/alert.html`)
  } else {
    void w.loadFile(join(__dirname, '../renderer/alert.html'))
  }
  return w
}

/** 把窗口摆到主显示器工作区居中并按当前条数定高，然后显示并置顶 */
function present(w: BrowserWindow): void {
  const h = alertWindowHeight(currentCount)
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea
  w.setBounds({
    x: Math.round(x + (width - ALERT_W) / 2),
    y: Math.round(y + Math.max(20, (height - h) / 2)),
    width: ALERT_W,
    height: h
  })
  w.show()
  w.setAlwaysOnTop(true, 'screen-saver')
  w.moveTop()
  w.focus()
}

function hideAlertWindow(): void {
  currentCount = 0
  if (win && !win.isDestroyed() && win.isVisible()) win.hide()
}

/**
 * 提醒队列变化时由 index.ts 调用：count > 0 显示 / 维持窗口，count = 0 隐藏。
 * 条数变化时同步改窗口高度并重新居中（多条同时到点时窗口能把它们都装下）。
 */
export function syncAlertWindow(count: number): void {
  currentCount = Math.max(0, count)
  if (currentCount === 0) {
    hideAlertWindow()
    return
  }
  if (process.env.ISLAND_NO_FOCUS_ALERT === '1') return
  if (!win || win.isDestroyed()) win = createWindow()
  const w = win
  if (w.webContents.isLoading()) {
    pendingShow = true
    return
  }
  present(w)
}

/** 退出应用前调用：放行关闭拦截并销毁窗口，避免拖住退出 */
export function closeAlertWindow(): void {
  forceClose = true
  currentCount = 0
  pendingShow = false
  if (win && !win.isDestroyed()) win.destroy()
  win = null
}
