import { BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'node:path'
import { sendToIsland } from './islandWindowRef'
import { addScheduleItem } from './scheduleStore'

/**
 * 全局快速记一条（SPEC-quick-capture）。
 *
 * 一个无边框小窗，按快捷键弹出、回车存为今天的日程、Esc / 失焦收起。
 * 单例：第一次呼出时创建，之后只 show / hide，避免反复建窗口。
 * 位置取鼠标所在屏幕的工作区，水平居中、垂直约 1/3 处，像搜索框一样出现在视线附近。
 */
const QUICK_W = 420
const QUICK_H = 76

let win: BrowserWindow | null = null

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: QUICK_W,
    height: QUICK_H,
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
    title: '快速记一条',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  w.setAlwaysOnTop(true, 'screen-saver')
  // 点别处就走：不打断用户当前在做的事
  w.on('blur', () => {
    if (!w.isDestroyed()) w.hide()
  })
  w.on('closed', () => {
    win = null
  })
  if (process.env['ELECTRON_RENDERER_URL']) {
    void w.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/quick.html`)
  } else {
    void w.loadFile(join(__dirname, '../renderer/quick.html'))
  }
  return w
}

function positionWindow(w: BrowserWindow): void {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const { x, y, width, height } = display.workArea
  w.setPosition(Math.round(x + (width - QUICK_W) / 2), Math.round(y + height * 0.28))
}

/** 呼出（托盘/快捷键调用）：窗口未被使用时创建，已存在则清空并聚焦 */
export function openQuickCapture(): void {
  if (!win || win.isDestroyed()) win = createWindow()
  const w = win
  positionWindow(w)
  const show = (): void => {
    if (w.isDestroyed()) return
    w.show()
    w.focus()
    w.webContents.send('quick:reset')
  }
  if (w.webContents.isLoading()) {
    w.webContents.once('did-finish-load', show)
  } else {
    show()
  }
}

function hideQuickCapture(): void {
  if (win && !win.isDestroyed()) win.hide()
}

/** 注册快速记一条的 IPC；必须在 app.whenReady 后调用 */
export function setupQuickCapture(): void {
  // e2e 与其它主进程入口用的打开通道（快捷键最终也走 openQuickCapture）
  ipcMain.handle('quick:open', () => {
    openQuickCapture()
    return true
  })
  ipcMain.handle('quick:save', (_e, text: unknown): boolean => {
    const t = String(text ?? '').trim()
    if (!t) return false
    addScheduleItem(t, null, null)
    // 让岛内待办/日程/收起态统计刷新：复用导入完成后的同一套刷新通道
    sendToIsland('data:imported')
    hideQuickCapture()
    return true
  })
  ipcMain.on('quick:hide', () => {
    hideQuickCapture()
  })
}
