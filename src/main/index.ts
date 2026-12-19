import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, screen, shell, Tray } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import {
  hideIslandManually,
  initFullscreenWatch,
  isIslandManuallyHidden,
  restoreIslandFromManual,
  setQuickCaptureHold,
  stopFullscreenWatch
} from './fullscreenWatch'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { setupTodoStore } from './todoStore'
import { setupNoteStore } from './noteStore'
import { setupStatus, stopStatus } from './statusStore'
import { setupShelfStore } from './shelfStore'
import { setupNotifyStore, stopNotifyStore } from './notifyStore'
import { setupScheduleStore, stopScheduleStore } from './scheduleStore'
import {
  cancelFocus,
  getFocusState,
  pauseFocus,
  resumeFocus,
  setupFocusStore,
  startFocus
} from './focusStore'
import { setupExportStore } from './exportStore'
import { setupImportStore } from './importStore'
import { setupPrefsStore, getPrefs, patchPrefs, onPrefsWritten, normalizeAccelerator } from './prefsStore'
import { setupMusicStore, stopMusicStore } from './musicStore'
import { setupLyricStore } from './lyricStore'
import { openSettings, setupSettingsWindow } from './settingsWindow'
import { openQuickCapture, setupQuickCapture } from './quickCaptureWindow'
import { closeAlertWindow, syncAlertWindow } from './alertWindow'
import { setupCleanupStore } from './cleanupStore'
import { setupResidueStore } from './residueStore'
import { setupAdminCleanupStore } from './adminCleanupStore'
import { setupSoftwareResidueStore } from './softwareResidueStore'
import { closePetWindow, setupPetWindow, syncPetWindow } from './petWindow'
import { initClipboardWatch } from './clipboardStore'
import { setIslandWindow } from './islandWindowRef'
import { setupLocalFileProtocol } from './localFileProtocol'
import { startupLog, startupLogSync } from './startupLog'
import { setupUpdater } from './updater'
import { FOCUS_DURATIONS, SHORTCUT_PAGES } from '../shared/types'
import type { ShelfOpenResult, ShelfRevealResult, ShortcutKey, ShortcutMap } from '../shared/types'

/**
 * 收起态窗口总高：胶囊 52（渲染层 .island.collapsed 的固定高）+ 下方横幅预留区 24。
 * 2026-11-16 用户 m01634 两轮要求胶囊「大一点」「还可以再大一点」，渲染层从 42 改到 52，
 * 这里同步 66→76（预留区仍够放横幅：.collapsed-banner 的 top:56px 布局 px）。
 *
 * 横幅（新消息到岛提示）显示在胶囊正下方的预留区，平时空置为透明。
 * 为什么常驻而不是横幅期临时加高：动态 setBounds 加高后，透明窗口新区域在 Windows 上
 * 可能不被合成器画出（实机截屏五轮验证：横幅 DOM/窗口尺寸全对但屏幕无像素）。
 * 常驻透明区靠 Windows 透明窗口 per-pixel 命中测试：透明像素点击自动穿透到下层窗口。
 */
const COLLAPSED_WIN_HEIGHT = 76
/** 收起态宽度上下限（防过窄/过宽）。2026-11-16 用户 m01634 胶囊放大后同步放宽 113~240 → 134~290 */
const COLLAPSED_MIN_W = 134
const COLLAPSED_MAX_W = 290
/**
 * 歌词条模式的上限（SPEC-collapsed-lyric-bar）。
 * 歌词条按参考视频做成一条宽胶囊：渲染层固定 400 视觉 px，这里留 420 的余量；
 * 普通收起态仍按 290 夹，不因为这项功能把日常胶囊放开。
 */
const COLLAPSED_LYRIC_MAX_W = 420
/** 收起态当前宽度（渲染层量出来的，默认值给个合理初始） */
let collapsedWidth = 168
/** 展开态尺寸（CSS 逻辑像素）：由渲染层按当前页内容量量出后经 IPC 下发，这里只存 */
// 展开态尺寸（2026-11-16 起改为「随内容自适应 + 有上限」，用户 m00791/m00795）：
// 1) SPEC-island-compact 把整岛按 zoom 0.75 缩小，所以上限从 {720,420} 收到 {540,315}；
// 2) 2026-11-11 曾按用户当次要求把各页改成固定尺寸（styles.css 写死 470×320 布局 px，
//    0.75 缩放后 ≈ 353×240 视觉 px）。2026-11-16 用户看到「下面的空间就是一块黑布」，
//    明确要求改成随内容伸缩、有最大范围、到上限后靠滚轮查看，遂推翻固定尺寸：
//    styles.css 的 .island.expanded 改成 width/height:max-content + min/max 上下限。
//    布局 340~720 × 150~420 与这里 0.75 缩放后的 {255,113}~{540,315} 一一对应，
//    改一边必须同步改另一边。（宽度下限 2026-11-16 晚由 300 抬到 340：头部状态区放大后
//    居中会压到左侧标题，e2e-head-order 的 H5a 报 overlapTitle=true。随后用户 m02546
//    要求统一各页左上角，徽章 26→30、标题 14→16/800，三字标题页仍差 9 布局 px，再抬到 380。）
// 3) 2026-11-16 晚用户 m03988「两边有点多余，去除掉」：布局最小宽 380→340、左右内边距 24→16，
//    视觉下限 285→255（每侧少约 11 视觉 px），置物架页标题与状态区仍有 8.5 布局 px 余量。
const EXPANDED_MIN = { width: 255, height: 113 }
const EXPANDED_MAX = { width: 540, height: 315 }
/** 展开态当前尺寸（渲染层量出来的）。初始值取组件网格的固定尺寸（340×362 布局 px ×0.75），
 *  2026-11-25 起展开前渲染层会先报一次真实尺寸，这里只是兜底，避免退回固定尺寸时代的 353×240。
 *  2026-11-27（SPEC-widget-drag 五卡等大后网格 330→362）同步初值：高度 248→272。 */
let expandedSize = { width: 255, height: 272 }
/** 距屏幕顶部的缝隙 */
const TOP_GAP = 6
/** 开合补间时长（毫秒）。原 500 ms，2026-11-25 用户嫌开合动画卡，收到 220 ms */
const TWEEN_MS = 220
/**
 * 尺寸上报的死区（视觉 px）。渲染层量出来的宽高会因缩放取整来回抖 ±1px，
 * 抖动一次就让窗口跟着改一次，肉眼就是「窗口边缘一直微微跳动」。
 * 1 视觉 px 在 0.75 缩放下 ≈ 1.33 布局 px，肉眼不可辨，直接忽略。
 */
const SIZE_DEADZONE_PX = 1

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let expanded = false
let tweenTimer: NodeJS.Timeout | null = null
/** 补间起点矩形与起始时刻 */
let tweenFrom: Electron.Rectangle | null = null
let tweenStart = 0
/**
 * 形态补间（2026-11-28 词面板开合 / 歌词页回网格）专用的窗口尺寸动画。
 *
 * 为什么不用「一次 setBounds 到起点/终点并集」：用户录屏逐帧看到点「词」的那一帧屏幕上
 * **同时出现两个岛**（旧窗口的一帧留在新窗口左上角，随后才合成出新画面）。一次性大跳变
 * 在透明置顶窗口上会让合成器把旧帧按新窗口原点摆一帧；主进程现有的开合补间是 16ms
 * 小步 setBounds，用户历次录屏里从未出现这种重影（本次录屏的胶囊→网格段同样没有）。
 * 所以这里也走小步补间，跳变幅度每帧只有几像素。
 *
 * 与 animateTo 分开的原因：时长由调用方指定；且变高时高度立即到位——渲染层的岛高是
 * 一步跳到终态的（内容已按终态排版，慢慢长会把底部控件裁掉）。
 */
let morphTimer: NodeJS.Timeout | null = null
let morphFrom: Electron.Rectangle | null = null
let morphTo: Electron.Rectangle | null = null
let morphStart = 0
let morphDuration = 220
/**
 * 最近一次改窗口矩形的时刻（ms）。抓屏入口用它兜住「补间刚结束、渲染层紧接着来拉底图」
 * 的窗口：desktopCapturer.getSources 实测阻塞 300ms 左右（与缩略图大小无关），
 * 落在动画附近就是肉眼可见的一卡（SPEC-backdrop-capture-idle）。
 */
let lastBoundsChangeAt = 0
// US-041 手动隐藏的唯一真源在 fullscreenWatch 的状态机（state === 'manual'）。
// 这里不再另存布尔值：2026-11-25 实测两份标志会分叉——横幅把岛叫亮时把主进程那份清成
// false，状态机却还停在 manual，托盘恢复因此漏发 island:manual-restore，岛卡在最上层、
// 最大化/真全屏都不再躲。

/**
 * 真正退出应用（US-034）。
 * 顺序很重要：先停各轮询（通知 30s、日程提醒 60s、音乐 1s）与常驻子进程，再 app.quit()。
 * 不先停的话，退出瞬间可能正好轮询到一条到点提醒，弹出一个「点不回去」的通知；
 * 音乐那条常驻 PowerShell 也会变成孤儿进程留在后台。
 */
function quitApp(): void {
  stopStatus()
  stopNotifyStore()
  stopScheduleStore()
  stopMusicStore()
  stopFullscreenWatch()
  // 宠物窗口是独立窗口（SPEC-deskpet-out）：不主动关它的话，它会拖住
  // window-all-closed 的判定，退出会卡在半路。先关掉再 quit。
  closePetWindow()
  // 闹钟式提醒窗（SPEC-focus-alarm-alert）同样要先销毁，否则会拦住退出
  closeAlertWindow()
  app.quit()
}

/**
 * 专注的托盘菜单项（SPEC-focus-water）。
 *
 * 2026-12-13 用户反馈「右键点『开始专注』没有反应」：此前这一行只是打开设置页，
 * 设置窗已经开着、又停在专注分区时，点完看起来什么都没发生。现在改成子菜单，
 * 点父项立刻弹出可执行的动作——开始 25/45/60 分钟，或对进行中的会话暂停/继续/放弃。
 * 状态仍在标签里（专注中 · 还剩 mm:ss）。
 * 2026-12-13 用户反馈托盘里打开设置页的入口太多，子菜单不再保留「打开专注设置…」，
 * 设置统一从「设置…」进入。
 */
function focusMenuItems(): MenuItemConstructorOptions[] {
  const { session, remainingMs } = getFocusState()
  if (!session) {
    return [
      {
        label: '开始专注',
        submenu: FOCUS_DURATIONS.map((m) => ({
          label: `${m} 分钟`,
          click: () => {
            startFocus(m)
          }
        }))
      }
    ]
  }
  const total = Math.ceil(remainingMs / 1000)
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  const running = session.endsAt !== null
  return [
    {
      label: running ? `专注中 · 还剩 ${mm}:${ss}` : `专注已暂停 · 还剩 ${mm}:${ss}`,
      submenu: [
        running
          ? {
              label: '暂停',
              click: () => {
                pauseFocus()
              }
            }
          : {
              label: '继续',
              click: () => {
                resumeFocus()
              }
            },
        {
          label: '放弃',
          click: () => {
            cancelFocus()
          }
        }
      ]
    }
  ]
}

/**
 * 岛内右键 / 托盘右键共用的菜单。设置（SPEC-settings-shell）+ 手动隐藏（US-041）+ 退出。
 * 导出数据（US-029）2026-11-11 起搬到设置窗口「常规 → 导出数据」，这里不再提供入口。
 *
 * 2026-11-12 加「桌宠出岛 / 收回岛里」（SPEC-deskpet-out）：
 * 用户原话「给右键添加一个出岛，不然每次都要点设置」。
 * 按当前 `petMode` 显示两项之一——已经出去了就显示「收回」，
 * 一个开关比一次点击更省事，也不用去菜单里找哪个是当前状态。
 * 2026-11-14（SPEC-deskpet-walk）：free 也是「出去了」，一样显示收回。
 */
function buildAppMenu(): Menu {
  // US-041：手动隐藏后岛不可见，菜单只在托盘右键可达——此时显示「显示灵动岛」
  const hiddenByUser = isIslandManuallyHidden()
  const focus = getFocusState()
  // 只有 window / free 才算「出去了」。不能写成 !== 'island'：
  // 老用户 prefs 里没有 petMode（undefined）时那会误判成已出岛，显示「收回」。
  const pm = getPrefs().petMode
  const petOut = pm === 'window' || pm === 'free'
  return Menu.buildFromTemplate([
    { label: '设置…', click: () => openSettings('general') },
    // 点一下等同按快捷键：快捷键被占用或用户不知道组合时的兜底入口。
    // 组合键可在 设置 → 快捷键 里改（SPEC-page-shortcuts），标签跟着当前值走；
    // 页面管理里关了随手记时不再显示组合（快捷键此刻也不会注册）。
    { label: quickCaptureMenuLabel(), click: () => quickCapture() },
    // 专注与喝水（SPEC-focus-water）：状态 + 直接操作（子菜单见 focusMenuItems）
    ...focusMenuItems(),
    ...(focus.water.present && focus.water.enabled
      ? [{ label: `今天喝水 ${focus.water.cups} 杯`, click: () => openSettings('focus') }]
      : []),
    { type: 'separator' },
    // 切 petMode 就够：petWindow.ts 里的 onPrefsWritten 会去开/关窗口，
    // 岛里的岛仔由 App.tsx 跟随 petMode 自行隐藏。这里不直接调 openPetWindow，
    // 是因为「偏好」才是唯一事实来源，绕过它会出现「窗口开了但偏好还是 island」。
    petOut
      ? {
          label: '让桌宠回到岛里',
          click: () => {
            patchPrefs({ petMode: 'island' })
          }
        }
      : {
          label: '让桌宠出岛…',
          click: () => {
            // SPEC-pet-out-mode（2026-11-29）：出岛方式由设置页单独选择，
            // 早先写死 window 导致「回岛后再出岛，自由走动变回独立窗口」（用户报障）。
            patchPrefs({ petMode: getPrefs().petOutMode ?? 'window' })
          }
        },
    { type: 'separator' },
    // 2026-11-25 修（用户实测「暂时隐藏没有任何反应」）：旧实现是主进程给渲染层发
    // `island:avoid-do-hide` 让渲染层再转发回来，但渲染层从来没有监听这个频道，
    // 主进程收到同一个频道也只置标志不隐藏 —— 点了等于什么都没做，菜单还会变成占位的
    // 「显示灵动岛」。现在两个方向都直接落地：隐藏调状态机的 hideIslandManually()，
    // 显示复用托盘左键同一条恢复路径。
    hiddenByUser
      ? { label: '显示灵动岛', click: () => restoreIsland() }
      : {
          label: '暂时隐藏灵动岛',
          click: () => {
            hideIslandManually()
            refreshTrayMenu()
          }
        },
    { type: 'separator' },
    { label: '退出灵动岛', click: () => quitApp() }
  ])
}

/**
 * 托盘菜单是一份构建时的快照：状态机是不是「手动隐藏」决定那一项是「暂时隐藏」还是「显示」，
 * 状态变了不重建，托盘里就一直是旧文案。
 * 2026-11-25 实测踩到：隐藏后托盘右键仍是「暂时隐藏灵动岛」，点下去又隐藏一次，岛回不来。
 */
function refreshTrayMenu(): void {
  if (!tray) return
  tray.setContextMenu(buildAppMenu())
}

/** 找回岛（托盘左键 / 菜单「显示灵动岛」共用）。
 * 无条件通知状态机（它自己判断在不在 manual，不在就直接忽略），再 showInactive 顶回最上层。
 * 两条纪律：① 不能先看主进程自己的标志——那个标志会被横幅叫亮时的 show 清掉，漏发通知后
 * 状态机永远卡在 manual；② 不能用 `webContents.send`——那个频道没有渲染层监听者，等于没发
 * （2026-11-25 探针复现：窗口亮着、判定却停摆）。直接调状态机导出的函数。 */
function restoreIsland(): void {
  restoreIslandFromManual()
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    refreshTrayMenu()
    return
  }
  mainWindow.showInactive()
  refreshTrayMenu()
}

/**
 * 组件全局快捷键（SPEC-quick-notes-hotkey / SPEC-page-shortcuts）。
 *
 * 前身是只有随手记一条的 `quickNoteShortcut`；用户第二轮澄清要「六个组件都能设，
 * 默认只有便签有」。现在按 `SHORTCUT_PAGES` 逐条维护：
 * - 偏好缺失 = 用组件默认（只有随手记 `Ctrl+Alt+N`）；
 * - 页面管理里关掉的组件不注册（快捷键指向一个看不到的页面没有意义），重新打开后自动恢复；
 * - 被其它程序占用时只写日志，托盘/右键菜单里的「随手记…」仍是兜底入口。
 *
 * 注册采用「先注册新组合、成功才注销旧组合」：改键失败时旧键继续可用。
 */
const registeredShortcuts = new Map<ShortcutKey, string>()

function shortcutDef(key: ShortcutKey): (typeof SHORTCUT_PAGES)[number] | undefined {
  return SHORTCUT_PAGES.find((d) => d.key === key)
}

/**
 * 某组件当前该用的组合键：用户设置优先，否则组件默认；都没有 = 未设置。
 * `shortcuts[key] === null` 表示用户明确关闭，不能回落默认（2026-11-28「不要强制有快捷键」）。
 */
function preferredShortcut(key: ShortcutKey): string | undefined {
  const map = getPrefs().shortcuts
  if (map && Object.prototype.hasOwnProperty.call(map, key)) {
    return map[key] ?? undefined
  }
  return shortcutDef(key)?.defaultAccelerator
}

/** 在待写入的 map 上算某组件的组合键（用于查重，不读盘） */
function shortcutFromMap(map: ShortcutMap, def: (typeof SHORTCUT_PAGES)[number]): string | undefined {
  if (Object.prototype.hasOwnProperty.call(map, def.key)) return map[def.key] ?? undefined
  return def.defaultAccelerator
}

/** 页面是否在「页面管理」里启用；没有自定义记录（全新安装）= 全部启用 */
function shortcutPageEnabled(page: number): boolean {
  // -1 = 不对应岛内页面（快速记一条）：不受页面管理开关影响
  if (page < 0) return true
  const pages = getPrefs().pagesCustom?.pages
  if (!Array.isArray(pages) || pages.length === 0) return true
  return pages.includes(page)
}

/** 给人看的写法：Control→Ctrl、Super→Win（存盘仍用 Electron accelerator 规范） */
function displayAccelerator(accel: string): string {
  return accel
    .split('+')
    .map((p) => (p === 'Control' ? 'Ctrl' : p === 'Super' ? 'Win' : p))
    .join(' + ')
}

/** 菜单标签：当前随手记组合可用时带上；页面被关或没组合时只写「随手记…」 */
function quickCaptureMenuLabel(): string {
  const accel = preferredShortcut('notes')
  const page = shortcutDef('notes')?.page ?? 5
  if (!accel || !shortcutPageEnabled(page)) return '随手记…'
  return `随手记…（${displayAccelerator(accel)}）`
}

type ShortcutResult = {
  ok: boolean
  /** 处理后的组合键；null = 该组件未设置（清除后且没有默认） */
  accelerator: string | null
  error?: 'occupied' | 'invalid' | 'failed' | 'used'
  /** error=used 时，占用这个组合的组件 */
  usedBy?: ShortcutKey
  /** 已保存但组件页面在「页面管理」里被关闭，重新打开页面后才会注册 */
  inactive?: boolean
}

/**
 * 呼出某个组件页：先让状态机允许岛现身（自动避让中也要留下来让用户操作），
 * 再恢复手动隐藏、显示并聚焦窗口，最后通知渲染层切页。
 * 展开/切页/输入框聚焦由渲染层负责——它才掌握页面状态。
 */
function openComponentPage(key: ShortcutKey): void {
  // 「快速记一条」（SPEC-quick-capture）：弹独立小窗，不展开岛
  if (key === 'quick') {
    openQuickCapture()
    return
  }
  const def = shortcutDef(key)
  if (!def) return
  // 先恢复「手动隐藏」，再挂 hold：restoreIsland 手动路径会置 tempVisible（给托盘找回用），
  // 挂 hold 时的 apply(false) 会把它清掉，否则光标移开岛后 checkCursor 会把正在写的岛收走。
  restoreIsland()
  setQuickCaptureHold(true)
  if (!mainWindow || mainWindow.isDestroyed()) {
    setQuickCaptureHold(false)
    startupLog('WARN component-shortcut: no main window')
    return
  }
  if (!mainWindow.isVisible()) mainWindow.show()
  mainWindow.moveTop()
  mainWindow.setAlwaysOnTop(true, 'screen-saver')
  mainWindow.focus()
  mainWindow.webContents.send('island:open-page', def.page)
}

/** 菜单「随手记…」：与快捷键走同一条路径 */
function quickCapture(): void {
  openComponentPage('notes')
}

/**
 * 尝试把一个组件快捷键注册到系统。
 * 只在页面启用时注册；成功写入 registeredShortcuts，失败返回 false。
 * 先注册再注销旧值可以让「改键失败」不损失旧键。
 */
function tryRegisterShortcut(key: ShortcutKey, accel: string): boolean {
  if (!shortcutPageEnabled(shortcutDef(key)!.page)) {
    // 页面被关：不注册，但记住用户设置（页面重新打开时 sync 会注册）
    return false
  }
  const prev = registeredShortcuts.get(key)
  if (prev === accel) return true
  let ok = false
  try {
    ok = globalShortcut.register(accel, () => openComponentPage(key))
  } catch (err) {
    startupLog(`WARN shortcut ${key} threw: ` + String(err))
  }
  if (!ok) {
    startupLog(`WARN shortcut ${key} unavailable (occupied?): ` + accel)
    return false
  }
  if (prev) globalShortcut.unregister(prev)
  registeredShortcuts.set(key, accel)
  startupLog(`shortcut ${key} registered: ` + accel)
  return true
}

/**
 * 让系统注册表和偏好保持一致：启动、偏好变化（设置页改键/页面管理开关）都走这里。
 * 只做差量：已经一致的键不重复注册，避免每写一次偏好就闪一下全局热键。
 */
function syncShortcuts(): void {
  for (const def of SHORTCUT_PAGES) {
    const want = preferredShortcut(def.key)
    const current = registeredShortcuts.get(def.key)
    const enabled = shortcutPageEnabled(def.page)
    if (!want || !enabled) {
      if (current) {
        globalShortcut.unregister(current)
        registeredShortcuts.delete(def.key)
      }
      continue
    }
    if (current === want) continue
    // 改键：tryRegisterShortcut 内部先注册新的、成功才注销旧的
    tryRegisterShortcut(def.key, want)
  }
}

/** 启动时按偏好注册；失败不弹窗、不阻塞启动，只留日志。 */
function registerComponentShortcuts(): void {
  syncShortcuts()
}

/**
 * 设置窗口改某个组件的快捷键（SPEC-page-shortcuts）。
 * accelerator=null/'' 表示清除：回到组件默认（随手记会回到 Control+Alt+N）。
 * 校验顺序：组件键 → 格式 → 是否已被其它组件占用 → 系统能否注册。
 * 成功才落盘；失败返回旧值供界面回显。
 */
ipcMain.handle('island:set-shortcut', (_e, keyRaw: unknown, accelRaw: unknown): ShortcutResult => {
  const key = SHORTCUT_PAGES.find((d) => d.key === keyRaw)?.key
  if (!key) return { ok: false, accelerator: null, error: 'invalid' }
  const def = shortcutDef(key)!
  const previous = preferredShortcut(key) ?? null
  const currentMap: ShortcutMap = { ...(getPrefs().shortcuts ?? {}) }

  // 清除：写 null 明确「不要快捷键」——不能删字段，否则有默认值的组件会立刻回默认，
  // 用户点「清除」等于没清（2026-11-28「不要强制有快捷键」）。
  if (accelRaw === null || accelRaw === '') {
    currentMap[key] = null
    patchPrefs({ shortcuts: currentMap })
    syncShortcuts()
    refreshTrayMenu()
    return { ok: true, accelerator: null }
  }

  const accel = normalizeAccelerator(accelRaw)
  if (!accel) return { ok: false, accelerator: previous, error: 'invalid' }

  // 与其它组件的组合键冲突：先拦下，避免 globalShortcut.register 返回一句模糊的 occupied
  for (const other of SHORTCUT_PAGES) {
    if (other.key === key) continue
    const otherAccel = shortcutFromMap(currentMap, other)
    if (otherAccel === accel) {
      return { ok: false, accelerator: previous, error: 'used', usedBy: other.key }
    }
  }

  // 注册成功才落盘；页面被关闭时 tryRegisterShortcut 返回 false 但值仍应保存，
  // 这样用户重新打开该页时快捷键自动回来（界面上会提示「该组件已关闭」由渲染层判断）。
  const pageEnabled = shortcutPageEnabled(def.page)
  if (pageEnabled && !tryRegisterShortcut(key, accel)) {
    return { ok: false, accelerator: previous, error: 'occupied' }
  }
  // 与组件默认值相同就删字段（缺失 = 默认），避免 prefs 里多一条无意义的显式值
  if (accel === def.defaultAccelerator) delete currentMap[key]
  else currentMap[key] = accel
  patchPrefs({ shortcuts: currentMap })
  refreshTrayMenu()
  return pageEnabled ? { ok: true, accelerator: accel } : { ok: true, accelerator: accel, inactive: true }
})

/**
 * 托盘图标（US-034）。窗口是 skipTaskbar: true，任务栏看不到它，
 * 托盘是用户找回岛和退出应用的入口。
 * 图标按 32×32 缩放到通知区域合适大小；拿不到图片时不建托盘（不阻塞启动）。
 */
function createTray(): void {
  if (tray) return
  // 开发版 __dirname = out/main → 上两级是项目根；打包版在 app.asar 内，
  // 所以 package.json 的 build.files 必须带上 build/icon.png（否则这里取不到）。
  const iconPath = join(__dirname, '..', '..', 'build', 'icon.png')
  let image = nativeImage.createFromPath(iconPath)
  if (image.isEmpty()) {
    console.warn('[tray] 托盘图标读取失败，跳过托盘：', iconPath)
    return
  }
  image = image.resize({ width: 32, height: 32 })
  tray = new Tray(image)
  tray.setToolTip('灵动岛')
  tray.setContextMenu(buildAppMenu())
  // 左键单击：把岛显示出来（切屏/被别的窗口挡住时的找回路径；
  // US-041 手动隐藏时也是找回入口，清手动标志）
  tray.on('click', () => restoreIsland())
}

/** 按主显示器工作区算出窗口矩形，水平居中、贴顶 */
function computeBounds(isExpanded: boolean): Electron.Rectangle {
  const { workArea } = screen.getPrimaryDisplay()
  const size = isExpanded
    ? expandedSize
    : { width: collapsedWidth, height: COLLAPSED_WIN_HEIGHT }
  return {
    x: Math.round(workArea.x + (workArea.width - size.width) / 2),
    y: workArea.y + TOP_GAP,
    width: size.width,
    height: size.height
  }
}

/**
 * 展开/收起补间。2026-11-25 从 500 ms 收到 220 ms，并且改成单调（渲染层会在 set-expanded
 * 之前先上报目标尺寸），把用户说的「震动」——窗口宽度先冲过头再缩回来——去掉。
 *
 * 为什么还保留逐帧补间、不改成一次 setBounds：实机逐帧截图实测，透明置顶窗口在「一次
 * 跳变尺寸 + 内容变换」后，合成器有几百毫秒不呈现新画面（屏幕上是空的/旧的）；连续
 * 小幅 setBounds 会强制它持续出帧。220 ms × 16 ms ≈ 14 帧，比原来的 500 ms（≈30 帧）
 * 少一半，配合渲染层的淡入缩放已经把卡顿感压下去。
 *
 * 2026-11-27 修「有应用盖在岛下面时展开卡顿、显示不完整」：
 * 旧实现只要补间在跑，任何一次 `animateTo` 都会把 `tweenStart` 重置成 now——而渲染层在
 * 入场期间会反复上报尺寸（ResizeObserver 去抖 + 结束补报 + 切页路径），用户机器上量到的
 * 尺寸有 ±1px 抖动，于是每 40ms 就把 220ms 的补间从头再来一次，窗口永远到不了终点。
 * 用户视频逐帧实测：岛高每帧 +1px、爬了约 1.7 秒（本机探针同条件复现：终值时刻
 * 244ms → 448ms，之后还在 274/275 之间来回跳）。
 * 现在：**方向不变就不重置计时**——补间每帧本来就用 `computeBounds(expanded)` 现算终点，
 * 中途换目标会自动收敛，不需要重来。只有方向翻转（展开↔收起）才起一段新补间。
 */
function animateTo(isExpanded: boolean): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  // 形态补间与开合补间同时存在时，后者接管窗口
  stopMorph()

  const sameDirection = isExpanded === expanded
  expanded = isExpanded
  lastBoundsChangeAt = Date.now()
  // 已在补间且方向没变：让现有补间继续走，终点下一帧自然按新目标算
  if (tweenTimer && sameDirection) return
  tweenFrom = win.getBounds()
  tweenStart = Date.now()
  if (tweenTimer) return // 方向翻转：沿用同一个定时器，但从当前位置重新计时
  tweenTimer = setInterval(tweenTick, 16)
  tweenTick()
}

/** 补间的一帧：从 tweenFrom 到当前目标矩形，easeOutCubic */
function tweenTick(): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) {
    if (tweenTimer) clearInterval(tweenTimer)
    tweenTimer = null
    return
  }
  const from = tweenFrom ?? win.getBounds()
  const to = computeBounds(expanded)
  const t = Math.min(1, (Date.now() - tweenStart) / TWEEN_MS)
  const e = 1 - Math.pow(1 - t, 3)
  win.setBounds({
    x: Math.round(from.x + (to.x - from.x) * e),
    y: Math.round(from.y + (to.y - from.y) * e),
    width: Math.round(from.width + (to.width - from.width) * e),
    height: Math.round(from.height + (to.height - from.height) * e)
  })
  if (t >= 1) {
    if (tweenTimer) clearInterval(tweenTimer)
    tweenTimer = null
    tweenFrom = null
    lastBoundsChangeAt = Date.now()
    win.setBounds(computeBounds(expanded))
  }
}

/**
 * 直接把窗口放到目标矩形，不做补间。用于切页（内容尺寸变化，不需要窗口动画）。
 * 若正好有开合补间在跑，先停掉它，避免两套尺寸互相覆盖。
 */
function applyBoundsNow(isExpanded: boolean): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  stopMorph()
  if (tweenTimer) {
    clearInterval(tweenTimer)
    tweenTimer = null
  }
  tweenFrom = null
  expanded = isExpanded
  lastBoundsChangeAt = Date.now()
  win.setBounds(computeBounds(isExpanded))
}

/** 停掉形态补间（新目标 / 开合 / 直接落位都会接管窗口） */
function stopMorph(): void {
  if (morphTimer) {
    clearInterval(morphTimer)
    morphTimer = null
  }
  morphFrom = null
  morphTo = null
}

/**
 * 窗口向目标矩形做小步补间（宽高一起走，除了「变高」那一档高度立即到位）。
 * 起终点写死在这里，避免每帧重算时目标变化（形态补间期间渲染层的尺寸上报被拦住）。
 */
function morphBoundsTo(target: Electron.Rectangle, ms: number): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  if (tweenTimer) {
    clearInterval(tweenTimer)
    tweenTimer = null
    tweenFrom = null
  }
  stopMorph()
  const from = win.getBounds()
  // 变高：高度立即到位。渲染层的岛此时已按终态排版，窗口慢慢长会把底部控件裁一截。
  if (target.height >= from.height) {
    from.height = target.height
    win.setBounds({ x: from.x, y: from.y, width: from.width, height: target.height })
  }
  morphFrom = from
  morphTo = target
  morphStart = Date.now()
  morphDuration = Math.max(1, ms)
  lastBoundsChangeAt = Date.now()
  morphTimer = setInterval(morphTick, 16)
  morphTick()
}

/**
 * 与渲染层 `morphEase` 同一条缓动（smoothstep）。
 *
 * 这里特意不用 easeOutCubic：形态补间是窗口和岛同时走，easeOut 第一帧就吃掉 20% 行程，
 * 窗口一帧跳 30px，既会把岛甩在外面裁掉，也正好是录屏里旧帧重影最明显的那一跳。
 * 两头慢的曲线让第一帧只差 1~2px，窗口和岛逐帧咬住。
 */
function morphEase(t: number): number {
  return t * t * (3 - 2 * t)
}

/** 形态补间的一帧：曲线见 morphEase（与渲染层岛补间同一条） */
function morphTick(): void {
  const win = mainWindow
  if (!win || win.isDestroyed() || !morphFrom || !morphTo) {
    stopMorph()
    return
  }
  const from = morphFrom
  const to = morphTo
  const t = Math.min(1, (Date.now() - morphStart) / morphDuration)
  const e = morphEase(t)
  win.setBounds({
    x: Math.round(from.x + (to.x - from.x) * e),
    y: Math.round(from.y + (to.y - from.y) * e),
    width: Math.round(from.width + (to.width - from.width) * e),
    height: Math.round(from.height + (to.height - from.height) * e)
  })
  if (t >= 1) {
    stopMorph()
    win.setBounds(to)
    lastBoundsChangeAt = Date.now()
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    ...computeBounds(false),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    // 任务栏/Alt+Tab 里显示的应用图标（开发版用源文件；打包版由 exe 图标接管）
    icon: join(__dirname, '../../build/icon.ico'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  // 浮在所有普通窗口之上，但仍可被用户切走
  mainWindow.setAlwaysOnTop(true, 'screen-saver')

  // 拖文件进来时 Chromium 默认会导航到该文件——拦掉，交给渲染层 onDrop 处理
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault())

  // 文件拖到收起态胶囊上：先放大成展开面板，让用户有地方松手
  ipcMain.on('island:drag-hover', () => {
    if (!expanded) animateTo(true)
  })

  // 点桌面/其他窗口（岛失焦）→ 自动收回。展开时点空白处同理
  mainWindow.on('blur', () => {
    // US-036 诊断探针：记录 blur 时刻，配合渲染层日志区分「真点桌面」与「IME 瞬时失焦」
    appendDiagLog(`main window blur; focused-after=${mainWindow?.isFocused() ?? 'no-win'}`)
    mainWindow?.webContents.send('island:window-blur')
  })
  // 注意：不开整窗穿透。收起态窗口仅 240×42，几乎全是胶囊本体；
  // Electron 的 setIgnoreMouseEvents(forward:true) 会让整个窗口（含胶囊）收不到点击，
  // 实测导致收起态点不开。若以后要精修四角，用原生 WS_EX_TRANSPARENT 分区域方案。

  mainWindow.on('ready-to-show', () => {
    mainWindow?.showInactive()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    // 登记处也要清：关掉的窗口引用留着，sendToIsland 会一直往死窗口发
    setIslandWindow(null)
  })

  // 登记给 notifyStore / clipboardStore 用（它们以前用 getAllWindows()[0]，
  // 桌宠出岛后 [0] 变成宠物窗口，横幅全发给了一个不监听该事件的窗口）。
  setIslandWindow(mainWindow)

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * 启动诊断日志（2026-11-18 加，起因见 docs/Spec/SPEC-startup-diagnostics.md）。
 *
 * 用户反馈「同学的机器上双击打不开，界面上什么都没有」。打包版默认不写任何日志，
 * 双击失败时用户/我们两边都只能猜（杀软拦截？系统太旧？初始化抛异常？）。
 * 这里做两件事：
 *  1. 每次启动往 `userData/startup.log` 追一行（版本、Electron 版本、系统版本、可疑环境变量）；
 *  2. 捕获未处理异常/未处理 Promise 拒绝，既写日志，也用原生对话框把「为什么打不开」显示出来
 *     —— 安装包未签名、缺运行环境、磁盘只读之类的问题都能第一时间看到原因，
 *     而不是双击后一片安静。
 *
 * 注意：日志写入失败绝不能影响启动（整段 try/catch）。日志文件放在数据目录里，
 * 设置窗口的「打开数据文件夹」就能直达。
 */
function describeEnv(): string {
  const parts = [
    'version=' + app.getVersion(),
    'electron=' + process.versions.electron,
    'chrome=' + process.versions.chrome,
    'packaged=' + app.isPackaged,
    'argv=' + JSON.stringify(process.argv.slice(1)),
    'exe=' + process.execPath,
    'cwd=' + process.cwd()
  ]
  // 已知会让打包版「双击没反应」的环境变量：设了它 Electron 会以纯 Node 方式跑，
  // 主进程逻辑根本不执行（[实测] 见 docs/facts/本机约束与踩坑.md）
  if (process.env['ELECTRON_RUN_AS_NODE']) parts.push('WARN:ELECTRON_RUN_AS_NODE=' + process.env['ELECTRON_RUN_AS_NODE'])
  if (process.env['ELECTRON_NO_ATTACH_CONSOLE']) parts.push('WARN:ELECTRON_NO_ATTACH_CONSOLE=1')
  return parts.join(' ')
}

process.on('uncaughtException', (err) => {
  const detail = err && err.stack ? err.stack : String(err)
  // 同步写：这行之后要弹框并 app.exit(1)，异步写会随进程一起消失
  startupLogSync('FATAL uncaughtException: ' + detail)
  try {
    dialog.showErrorBox(
      '灵动岛启动失败',
      '程序遇到错误，没能正常启动。\n\n' +
        String((err && err.message) || err) +
        '\n\n日志：' +
        join(app.getPath('userData'), 'startup.log')
    )
  } catch {
    /* 连对话框都弹不出来（极端情况）就只剩日志 */
  }
  app.exit(1)
})

process.on('unhandledRejection', (reason: unknown) => {
  const detail = reason instanceof Error ? reason.stack ?? reason.message : String(reason)
  startupLog('WARN unhandledRejection: ' + detail)
})

startupLog('=== 启动 ' + describeEnv())

/**
 * 单实例锁（2026-11-17 加）。
 *
 * 为什么需要：用户机器重启后同时出现了**两个岛**。原因是注册表 HKCU\...\Run 里有两条自启：
 * 早期版本写的 `electron.app.灵动岛`（Electron 默认名）和现在的 `com.xcjack.lingdong-island`
 * （改用自定义 appId 后写的），两条都指向同一个 exe —— 于是开机起两个实例，各自一个岛窗口、
 * 各自一个常驻判定进程抢同一个心跳文件。过时那条已手工删掉，这里加锁兜底：
 * 任何方式重复启动（自启、双击、开发预览版与装机版同时开）第二个实例都直接退出，
 * 并尽量把已有的岛叫到前面。
 *
 * 注意：E2E 都用 `--user-data-dir` 隔离数据目录，Electron 的单实例锁按 userData 划分，
 * 所以互不干扰。
 */
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = mainWindow
    if (win && !win.isDestroyed()) {
      if (!win.isVisible()) win.showInactive()
      win.moveTop()
    }
  })
}

app.whenReady().then(() => {
  // 拿不到锁的实例已经 quit 了，别再往下初始化（否则会建第二个岛、起第二个辅助进程）
  if (!hasSingleInstanceLock) return
  startupLog('whenReady ok, creating window')
  // 通知归属（US-029 反馈修复）：Windows 上不设 AppUserModelId，系统通知可能
  // 归不到本应用而不弹出。id 必须与打包配置的 appId 一致才能对上快捷方式。
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.xcjack.lingdong-island')
  }
  // 本地图片自定义协议（2026-11-12）：开发预览版的页面源是 http://localhost:5173，
  // 从 http 源引用 file:// 本地图片会被 Chromium 拦掉，通知横幅/置物架图标全变空白。
  // 注册成 ldapp:// 就能跨源加载（协议特权已在模块顶层登记）。
  setupLocalFileProtocol()
  setupTodoStore()
  setupNoteStore()
  setupStatus()
  setupShelfStore()
  setupNotifyStore()
  setupScheduleStore()
  // 专注计时与喝水提醒（SPEC-focus-water）：状态变化时重建托盘菜单，让剩余时间跟着走；
  // 提醒队列变化时同步闹钟式提醒窗（SPEC-focus-alarm-alert）
  setupFocusStore({
    onTrayChange: () => refreshTrayMenu(),
    onAlertsChange: (alerts) => syncAlertWindow(alerts.length)
  })
  setupExportStore()
  setupImportStore()
  setupPrefsStore()
  // 开机自启对账（SPEC-autostart-persist）：偏好已加载，安装版按它恢复/清理系统自启项
  reconcileAutostart()
  setupMusicStore()
  // 歌词（SPEC-music-lyric）：只注册 IPC，真正联网只在渲染层来问时才发生
  setupLyricStore()
  setupSettingsWindow()
  // 全局快速记一条（SPEC-quick-capture）：注册 IPC，窗口在第一次呼出时创建
  setupQuickCapture()
  // 空间清理（SPEC-space-cleanup）：只注册扫描/清理 IPC，真正的文件操作要用户点才做
  setupCleanupStore()
  setupResidueStore()
  setupAdminCleanupStore()
  setupSoftwareResidueStore()
  // 自动更新（SPEC-auto-update）：注册 IPC 与定时检查；开发版只登记「不支持」状态
  setupUpdater()
  // 桌宠独立小窗口（SPEC-deskpet-out）：注册 IPC + 订阅偏好变化。
  // 必须在 createWindow 之前——偏好里可能已经是 window 模式，启动时就该把它开出来。
  setupPetWindow({ onQuit: () => quitApp() })
  initClipboardWatch()
  createWindow()
  // 按当前 petMode 决定要不要把桌宠放出去（偏好缺失时是 island，这里什么都不做）
  syncPetWindow()
  createTray()
  registerComponentShortcuts()
  // US-041 全屏自动避让：判定辅助进程 + 状态机 + 感应窗
  // 策略（三档，SPEC-avoid-mode-and-latency）每次评估现读一份，改设置后 150ms 内生效
  initFullscreenWatch(
    () => mainWindow,
    (hidden) => {
      // 状态落地后重建托盘菜单：手动隐藏 / 恢复 / 横幅叫亮都会改「暂时隐藏 ↔ 显示」文案
      refreshTrayMenu()
      mainWindow?.webContents.send('island:avoid-changed', hidden)
    },
    () => getPrefs().avoidMode ?? 'maximized'
  )
  // 页面管理开关会影响「哪些组件的快捷键该注册」：任何偏好写入后做一次差量同步
  // （不含快捷键改动也只是一次 Map 比较，代价可忽略）。
  // 托盘菜单也是一份构建时快照：桌宠出岛/回到岛里、随手记快捷键标签都读当时的 prefs，
  // 不重建就会一直显示旧文案（2026-11-29 修）。岛内右键每次现建，不受影响。
  onPrefsWritten(() => {
    syncShortcuts()
    refreshTrayMenu()
  })
  // 渲染层菜单发起的手动隐藏由 fullscreenWatch 自己接（island:manual-hide 同一个频道）；
  // 这里只跟着刷托盘文案，避免「状态已变、菜单还写暂时隐藏」。
  ipcMain.on('island:manual-hide', () => {
    refreshTrayMenu()
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', () => {
  // 全局快捷键跟着应用退出一起注销，避免注册表里留下悬挂组合
  globalShortcut.unregisterAll()
})

app.on('window-all-closed', () => {
  // 设置窗口是独立窗口（SPEC-settings-shell）：关掉它不能等于退出应用。
  // 岛上窗口（mainWindow）还在时不算「全部窗口关闭」；这里额外兜一层，
  // 用户手动关掉设置窗后岛仍然活着的正常路径不会走到这。
  stopStatus()
  stopNotifyStore()
  stopScheduleStore()
  stopMusicStore()
  app.quit()
})

// 渲染进程请求改变展开状态
ipcMain.on('island:set-expanded', (_event, value: boolean, instant: unknown) => {
  // 收起 = 用户结束这次随手记：释放快捷键呼出的 hold，交回避让策略（SPEC-quick-notes-hotkey）
  if (value === false) setQuickCaptureHold(false)
  // 歌词态切换（2026-11-28）：宽度是变窄，旧的入场插值只处理「宽高都变大」，会裁岛；
  // 用户明确要求这一处不要动画，所以直接 setBounds 一步到位。即使已经在补间中也要截停。
  if (instant === true) {
    if (!value) appendDiagLog(`render set-expanded=false (lyric instant); hasFocus=${mainWindow?.isFocused() ?? 'no-win'}`)
    applyBoundsNow(value)
    return
  }
  if (value === expanded) return
  // US-036 诊断探针：收起发生时记录一行，便于定位「打字时岛自己收起」的真实路径。
  // 诊断稳定后可整体移除（连同 logDiag 通道）。
  if (!value) appendDiagLog(`render set-expanded=false; hasFocus(主进程视角)=${mainWindow?.isFocused() ?? 'no-win'}`)
  // 2026-11-25 用户「打开和关闭时的震动动画容易卡」：补间从 500ms 收到 220ms，
  // 且渲染层会先上报目标尺寸再触发，窗口单调展开、不再先冲过头再缩回来。
  // （不能改成一次 setBounds：实测透明窗跳变后合成器几百毫秒不呈现新画面。）
  animateTo(value)
})

// 诊断日志：追加写 userData/collapse-log.txt（探针，US-036 定位用）
// 2026-11-22 改异步（SPEC-perf-no-sync-ps）：旧版用 appendFileSync，每次窗口失焦/收起
// 都在主线程上等一次磁盘 I/O。探针本身要留，但不应该参与「点一下就卡」的体感。
function appendDiagLog(line: string): void {
  // 生产版不写（SPEC-idle-cost-reclaim）：这是 US-036「打字时岛自己收起」的排障探针，
  // 2026-11-19 已定位收口。它挂在每次窗口失焦/收起上，留着只会让用户数据目录常年增长。
  if (app.isPackaged) return
  try {
    const fs = require('node:fs') as typeof import('node:fs')
    const path = require('node:path') as typeof import('node:path')
    const file = path.join(app.getPath('userData'), 'collapse-log.txt')
    fs.appendFile(file, `${new Date().toISOString()} ${line}\n`, () => {
      /* 写失败不影响功能 */
    })
  } catch {
    /* 探针日志失败不影响功能 */
  }
}

// 渲染层诊断上报（探针）：blur 去抖判定结果、键盘事件等
ipcMain.on('island:log-diag', (_event, line: unknown) => {
  appendDiagLog(String(line ?? ''))
})

// 渲染层量出收起态内容宽度后下发（随信息数量自适应：有电量时宽、无电量时窄）
ipcMain.on('island:set-collapsed-width', (_event, value: unknown, lyric: unknown) => {
  const w = Number(value)
  if (!Number.isFinite(w)) return
  const maxW = lyric === true ? COLLAPSED_LYRIC_MAX_W : COLLAPSED_MAX_W
  const next = Math.round(Math.min(maxW, Math.max(COLLAPSED_MIN_W, w)))
  // 1px 死区，理由同 SIZE_DEADZONE_PX（收起态同样会被取整抖动带着来回改窗口宽度）
  if (Math.abs(next - collapsedWidth) <= SIZE_DEADZONE_PX) return
  collapsedWidth = next
  // 只在收起态时立即应用（展开态下次收起时自然生效）
  if (!expanded && mainWindow && !mainWindow.isDestroyed()) {
    // 收起补间途中：从当前位置重起补间，别抢一次 setBounds 造成闪一下
    if (tweenTimer) {
      animateTo(false)
      return
    }
    lastBoundsChangeAt = Date.now()
    mainWindow.setBounds(computeBounds(false))
  }
})

// 收起态窗口高 42px 只装得下胶囊；横幅需要 46px 额外空间。
// **关键约束（第五轮截图实锤）**：岛贴屏幕顶（TOP_GAP=6），胶囊上方屏幕只剩 ~12px——
// （历史）横幅期动态加高方案已废弃：实机截屏五轮验证，动态 setBounds 后透明窗口新增区域
// 在 Windows 上不被合成器画出——横幅 DOM/尺寸/可见性全对但屏幕无像素。
// 现方案：收起窗口常驻 COLLAPSED_WIN_HEIGHT（胶囊+横幅预留区），横幅显示不需要主进程配合，
// set-banner-visible IPC 保留为空操作（渲染层调用点不删，避免改三处）。
ipcMain.on('island:set-banner-visible', () => {})

// 渲染层量出展开态内容尺寸后下发（随各页内容量自适应，clamp 防过小/过大）。
// 用 handle 而不是 on：渲染层切页时要等「窗口已改好」再显示新页（SPEC-switch-size-sync），
// 返回值就是这个回执。ipcRenderer.invoke 在 handler 返回后才 resolve。
ipcMain.handle('island:set-expanded-size', (_event, w: unknown, h: unknown) => {
  const nw = Number(w)
  const nh = Number(h)
  if (!Number.isFinite(nw) || !Number.isFinite(nh)) return { ...expandedSize }
  const next = {
    width: Math.round(Math.min(EXPANDED_MAX.width, Math.max(EXPANDED_MIN.width, nw))),
    height: Math.round(Math.min(EXPANDED_MAX.height, Math.max(EXPANDED_MIN.height, nh)))
  }
  // 1px 死区（2026-11-27）：渲染层量出来的尺寸会因缩放取整来回抖 ±1px，
  // 每次抖动都会走到下面的 applyBoundsNow / animateTo，窗口跟着来回跳 1px。
  // 用户视频逐帧实测：展开结束后窗口还在 274/275 之间反复跳（探针同条件复现 6 帧回退）。
  // 1 视觉 px 在 0.75 缩放下不到 1.4 布局 px，肉眼不可辨，直接忽略。
  if (
    Math.abs(next.width - expandedSize.width) <= SIZE_DEADZONE_PX &&
    Math.abs(next.height - expandedSize.height) <= SIZE_DEADZONE_PX
  ) {
    return { ...expandedSize }
  }
  expandedSize = next
  // 只在展开态时立即应用（收起态下次展开时自然生效）
  if (expanded && mainWindow && !mainWindow.isDestroyed()) {
    // 展开补间途中收到新尺寸：从当前位置重起补间（单调收敛，不来回跳）
    if (tweenTimer) {
      animateTo(true)
      return { ...expandedSize }
    }
    applyBoundsNow(true)
  }
  return { ...expandedSize }
})

/**
 * 渲染层要求「窗口跟着岛一起，用 ms 毫秒补间到新尺寸」（2026-11-28，词面板开合 / 歌词页回网格）。
 *
 * 与 island:set-expanded-size 的区别：不做一次性 setBounds，改走 morphBoundsTo 的 16ms
 * 小步补间。点「词」时窗口从 255 变到 402，一次跳变在用户录屏里会留一帧旧窗口重影
 * （见 morphBoundsTo 注释）；小步补间把每帧的窗口位移压到几像素，合成器不会露旧帧。
 * expandedSize 在这里就改成终点：补间期间渲染层的尺寸上报被 islandMorphRef 拦住，
 * 动画结束后再报一次同值会被 1px 死区吃掉，不会把窗口拽回去。
 */
ipcMain.handle('island:set-expanded-size-animated', (_event, w: unknown, h: unknown, ms: unknown) => {
  const nw = Number(w)
  const nh = Number(h)
  const nms = Number(ms)
  if (!Number.isFinite(nw) || !Number.isFinite(nh)) return { ...expandedSize }
  const next = {
    width: Math.round(Math.min(EXPANDED_MAX.width, Math.max(EXPANDED_MIN.width, nw))),
    height: Math.round(Math.min(EXPANDED_MAX.height, Math.max(EXPANDED_MIN.height, nh)))
  }
  if (
    Math.abs(next.width - expandedSize.width) <= SIZE_DEADZONE_PX &&
    Math.abs(next.height - expandedSize.height) <= SIZE_DEADZONE_PX
  ) {
    return { ...expandedSize }
  }
  expandedSize = next
  if (expanded && mainWindow && !mainWindow.isDestroyed()) {
    morphBoundsTo(computeBounds(true), Number.isFinite(nms) ? nms : TWEEN_MS)
  }
  return { ...expandedSize }
})

// ---------- 岛背后的「真透视」底色（SPEC-island-themes 第二轮） ----------
// 目标：B 主题（亮色乳白玻璃）要像效果图那样，能隐约看见桌面颜色在岛底下晕开。
//
// 为什么非得抓屏（两条都是实测结论，见 docs/facts/本机约束与踩坑.md）：
//   1) 透明 Electron 窗口上 backdrop-filter 采不到窗口背后的桌面像素，只会采样到窗口自己的透明底；
//   2) Windows 的 backgroundMaterial('acrylic'/'mica') 加在透明窗上会把窗口变成不透明灰板，反而丢掉透明。
// 所以只剩「自己抓一块桌面 → 交给渲染层当背景 → CSS 模糊」这一条路。
//
// 三条硬约束：
//   1) **不能靠开关 setContentProtection 来躲开岛自己**（第一版这么干，被用户抓包「老是闪」）：
//      Windows 在切换 WDA_EXCLUDEFROMCAPTURE 的那一瞬间会把窗口换成一张旧的缓存画面 ——
//      录屏逐帧实测，每 1.5s 有 4~5 帧显示的是「启动时的收起态小胶囊」，肉眼就是突然缩一下再弹回来。
//      现在改成：照常抓（岛会在图里），再把岛占的那块矩形**用左右两侧的真实桌面像素横向插值填掉**。
//      反正最后要 blur(22px)，插值出来的低频色块和真桌面看不出区别。
//   2) 图只回给渲染层当 CSS 背景，不落盘、不进日志；渲染层也只在内存里持有。
//   3) 由渲染层按需拉取（收起 5s / 展开 1.5s 一次），主进程不自己起定时器 —— 岛隐藏时没人拉就没有开销。
let backdropBusy = false
/** 本次抓屏开始时刻。desktopCapturer 偶发挂住时 finally 不会执行，不能让它永久占位（SPEC-backdrop-no-freeze） */
let backdropStartedAt = 0
/** 抓屏序号：迟到的旧调用返回时，不能清掉新一轮的 busy 标记 */
let backdropSeq = 0

ipcMain.handle('island:backdrop', async (): Promise<string | null> => {
  const win = mainWindow
  if (!win || win.isDestroyed() || !win.isVisible()) return null
  // 上一次还没抓完（低端机/4K 屏可能超 200ms）就跳过这一拍；
  // 但超过 5s 视为挂死，放行新一轮——否则底图会永久停在旧帧（2026-11-29 用户报障）。
  if (backdropBusy && Date.now() - backdropStartedAt < 5000) return null
  // 开合补间进行中不抓屏（2026-11-26，SPEC-expand-clip）：desktopCapturer.getSources 实测
  // 阻塞主进程 135~192ms，会把 16ms 的补间定时器卡出一个 100ms 级空档 —— 窗口停在原地、
  // 岛已经展开，屏幕上就是「只剩页头一条」的裁切态。
  // 2026-11-28（SPEC-backdrop-capture-idle）复测：本机已到 **300ms** 量级，且与缩略图大小
  // 无关（0.35/0.15/0.08 三档都是 300±5ms）。CDP 逐帧实测：渲染层展开态每 1.5s 拉一次，
  // 每次都在屏幕上冻出 320~365ms 的空档——用户说的「还是卡」就是它。
  // 现在补间之外再加一道「最近 1s 动过窗口就拒绝」，并由渲染层改成「停手 2.5s 才拉」。
  // 尺寸闸门 1000ms → 150ms（2026-11-29）：动画本身（补间 220ms / 形态补间）由上面两个 timer
  // 挡住，动画结束后 150ms 足够让首帧落地；原来的 1s 让「展开后底图换新」多了一秒空窗。
  if (tweenTimer || morphTimer || Date.now() - lastBoundsChangeAt < 150) return null
  backdropBusy = true
  backdropStartedAt = Date.now()
  const seq = ++backdropSeq
  try {
    const bounds = win.getBounds() // DIP
    const display = screen.getDisplayMatching(bounds)
    const sf = display.scaleFactor || 1
    // 缩略图只取全屏物理像素的 35%：模糊之后根本看不出画质差别，耗时却从 ~150ms 降到 ~60ms
    const thumbW = Math.max(64, Math.round(display.size.width * sf * 0.35))
    const thumbH = Math.max(64, Math.round(display.size.height * sf * 0.35))

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: thumbW, height: thumbH }
    })
    if (!sources.length) return null
    const src = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
    const img = src.thumbnail
    const size = img.getSize()
    if (size.width < 8 || size.height < 8) return null
    // 缩略图 px / 屏幕物理 px；显示器可能被系统缩放，用实际尺寸反推最稳
    const ratio = size.width / (display.size.width * sf)
    const toPx = (dip: number): number => Math.round(dip * sf * ratio)
    // 岛自己的矩形（缩略图坐标）
    const ix = Math.max(0, Math.min(toPx(bounds.x - display.bounds.x), size.width - 8))
    const iy = Math.max(0, Math.min(toPx(bounds.y - display.bounds.y), size.height - 8))
    const iw = Math.max(8, Math.min(toPx(bounds.width), size.width - ix))
    const ih = Math.max(8, Math.min(toPx(bounds.height), size.height - iy))

    // 往外多抓一圈真实桌面：既给模糊留上下文，也给插图提供干净的左右采样列。
    // 必须四边同宽（取能放下的最大值）：岛贴着屏幕顶，若只按"能扩多少扩多少"，
    // 上下不对称会让 crop 中心偏离岛中心，cover 之后底图整体错位。
    const pad = Math.max(
      0,
      Math.min(Math.round(36 * ratio), ix, iy, size.width - (ix + iw), size.height - (iy + ih))
    )
    const cx = ix - pad
    const cy = iy - pad
    const cw = iw + pad * 2
    const ch = ih + pad * 2
    const crop = img.crop({ x: cx, y: cy, width: cw, height: ch })

    // 把岛那块矩形填掉：每一行取左右紧贴的桌面列，按 smoothstep 横向插值。
    // 岛的圆角外本来就是透明窗（能拍到底下的真桌面），这几列也一起被覆盖，不影响。
    const hx = ix - cx
    const hy = iy - cy
    const hw = Math.min(iw, cw - hx)
    const hh = Math.min(ih, ch - hy)
    if (hw > 0 && hh > 0 && cw > 2) {
      const bmp = crop.toBitmap() // BGRA，行优先
      const lx = Math.max(0, hx - 1)
      const rx = Math.min(cw - 1, hx + hw)
      const hasL = lx < hx
      const hasR = rx >= hx + hw
      if (hasL || hasR) {
        for (let y = hy; y < hy + hh; y++) {
          const row = y * cw * 4
          const l = row + lx * 4
          const r = row + rx * 4
          const l0 = bmp[l]
          const l1 = bmp[l + 1]
          const l2 = bmp[l + 2]
          const r0 = bmp[r]
          const r1 = bmp[r + 1]
          const r2 = bmp[r + 2]
          // 两侧取不到的极端情况（岛贴屏边）就用另一侧整行铺满
          const a0 = hasL ? l0 : r0
          const a1 = hasL ? l1 : r1
          const a2 = hasL ? l2 : r2
          const b0 = hasR ? r0 : l0
          const b1 = hasR ? r1 : l1
          const b2 = hasR ? r2 : l2
          for (let x = hx; x < hx + hw; x++) {
            const t0 = (x - hx + 1) / (hw + 1)
            const t = t0 * t0 * (3 - 2 * t0) // smoothstep：与两侧桌面接缝处导数为 0
            const o = row + x * 4
            bmp[o] = Math.round(a0 + (b0 - a0) * t)
            bmp[o + 1] = Math.round(a1 + (b1 - a1) * t)
            bmp[o + 2] = Math.round(a2 + (b2 - a2) * t)
            bmp[o + 3] = 255
          }
        }
      }
      return nativeImage.createFromBitmap(bmp, { width: cw, height: ch }).toDataURL()
    }
    // 连一行干净的桌面像素都取不到（岛把整屏占满这种理论上不可能的情况）：
    // 宁可不给底图，也不能把岛自己当底图回灌，否则会一层层糊上去
    return null
  } catch {
    // 抓屏失败（远程桌面、显卡驱动异常等）不能影响界面：渲染层拿不到就退回静态乳白玻璃
    return null
  } finally {
    // 只有「最新一轮」才能清 busy：挂死的旧调用后来返回时不能把新调用的标记抹掉
    if (seq === backdropSeq) backdropBusy = false
  }
})

/**
 * 持续抓屏流（SPEC-backdrop-live-stream，2026-11-29）：给渲染层的 getUserMedia 找岛所在那块屏。
 * 只在建流/换屏时调一次，返回的换算信息让渲染层把「窗口 DIP 矩形」映射到视频帧的物理像素。
 * 快照轮询仍保留：流建立失败时回退。
 */
ipcMain.handle('island:capture-source', async () => {
  const win = mainWindow
  if (!win || win.isDestroyed()) return null
  const bounds = win.getBounds()
  const display = screen.getDisplayMatching(bounds)
  // 只要 source id，不要缩略图：给 1×1，避免白等一张大图
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1, height: 1 }
  })
  if (!sources.length) return null
  const src = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
  return {
    sourceId: src.id,
    displayId: String(display.id),
    scaleFactor: display.scaleFactor || 1,
    displayBounds: display.bounds,
    bounds
  }
})

// 打开置物架里的文件（用系统默认程序）
// 返结构化的结果而不是原始字符串：文件已不在时直接回 missing，
// 不让 shell.openPath 的英文系统报错（如 "Failed to open path"）透到界面上。
ipcMain.handle('shelf:open', async (_e, path: unknown): Promise<ShelfOpenResult> => {
  const p = String(path ?? '')
  if (!p) return { ok: false, reason: 'empty' }
  if (!existsSync(p)) return { ok: false, reason: 'missing' }
  const err = await shell.openPath(p)
  // 成功时 openPath 返回空字符串
  if (!err) return { ok: true, reason: 'ok' }
  return { ok: false, reason: 'failed', detail: err }
})

// 在资源管理器里显示文件；文件已不在时同样如实回报，让界面能说明原因
ipcMain.handle('shelf:show-in-folder', (_e, path: unknown): ShelfRevealResult => {
  const p = String(path ?? '')
  if (!p) return { ok: false, reason: 'empty' }
  if (!existsSync(p)) return { ok: false, reason: 'missing' }
  shell.showItemInFolder(p)
  return { ok: true, reason: 'ok' }
})

// ---------- 退出入口（US-034） ----------
// 窗口是 skipTaskbar: true 且 frame: false，没有标题栏关闭按钮，任务栏也没有图标，
// 加上没有托盘的话，用户想关掉它只能去任务管理器结束进程。这里补两条路：
//   1）岛内右键 → 渲染层发 app:show-menu → 主进程在光标处弹原生菜单
//   2）通知区域托盘图标右键 → 同一个菜单
// 两者最终都调 quitApp()，是真正的进程退出，不是隐藏窗口。

// 岛内右键：在光标处弹出菜单（菜单是系统原生的，不受岛的半透明样式影响）。
// 菜单打开期间窗口会失焦、光标也会离开岛，渲染层若照旧收起，用户还没把鼠标移到
// 「暂时隐藏灵动岛」，岛就缩回去了（2026-11-25 用户报障，SPEC-app-menu-collapse）。
// 所以菜单关闭时给渲染层发一条结束通知，渲染层再决定要不要收起。
ipcMain.on('app:show-menu', () => {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  const notifyClosed = (): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('island:app-menu-closed')
    }
  }
  try {
    buildAppMenu().popup({ window: win, callback: notifyClosed })
  } catch (err) {
    // 弹不出来时也要把「菜单结束」告诉渲染层，否则它一直以为菜单开着、永远不自动收起
    notifyClosed()
    startupLog('WARN app menu popup failed: ' + String(err))
  }
})

// （2026-11-25 删除）旧的 `island:avoid-do-hide` 频道：菜单只给渲染层发消息、渲染层没有
// 监听，主进程也只置标志不隐藏，是彻底的死链路；现在菜单直接调 hideIslandManually()。

// 渲染层直接请求退出（目前菜单点击走主进程自己的 quitApp，这里留给以后做「确认后退出」）
ipcMain.on('app:quit', () => {
  quitApp()
})

// ---------- 开机自启 ----------

// 查询当前开机自启状态
// 注意 1：get/set 必须传同样的 args——Electron 在 Windows 上按「exe 路径+启动参数」
// 匹配 HKCU\...\Run 里的值，参数不一致时 openAtLogin 永远读回 false（实测踩坑）。
// 注意 2：args 必须含 **绝对** app 路径。开机启动时工作目录是 C:\WINDOWS\system32，
// 相对路径 '.' 会解析到 system32 → 「Unable to find Electron app at
// C:\WINDOWS\system32」（用户重启实测弹错）。
// 注意 3：打包版 electron.exe 自带 app（asar），args 只需 --hidden；开发版裸引擎
// 必须带项目根路径。__dirname 反推（out/main → 上两级）只对开发版成立，asar 里
// 会指到 resources\app.asar 而不是安装根，所以用 app.isPackaged 分支。
const AUTOSTART_ARGS: string[] = app.isPackaged
  ? ['--hidden']
  : [join(__dirname, '..', '..'), '--hidden']

/** 读取系统里真实的自启状态（必须与写入传同一组 args） */
function readAutostart(): boolean {
  return app.getLoginItemSettings({ args: AUTOSTART_ARGS }).openAtLogin === true
}

/** 写系统自启项并读回真实结果（系统拒绝时不能按入参报告成功） */
function applyAutostart(on: boolean): boolean {
  app.setLoginItemSettings({
    openAtLogin: on,
    // 自启时以隐藏方式拉起（窗口逻辑自己 ready-to-show showInactive）
    args: AUTOSTART_ARGS
  })
  return readAutostart()
}

ipcMain.handle('autostart:get', () => readAutostart())

// 设置/取消开机自启
ipcMain.handle('autostart:set', (_e, on: unknown) => {
  const desired = on === true
  // 先记用户选择再写系统（SPEC-autostart-persist）：自启项只存在注册表里，
  // 会被卸载/改名/换安装路径弄丢；prefs.json 在 userData 里，更新卸载都不动它。
  patchPrefs({ autoStart: desired })
  const real = applyAutostart(desired)
  // 广播真实状态（SPEC-settings-shell 阻断项 B2）：岛头部胶囊与设置窗口的开关是两处
  // 独立渲染进程，不广播的话改完只有当前窗口变，另一处要等到重启才同步。
  // 用真实值而非入参——系统拒绝写入时两边都得看到实际结果。
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('autostart:changed', real)
  }
  return real
})

/**
 * 启动时对账（SPEC-autostart-persist）：把 prefs 里的用户选择与系统注册表项对齐。
 *
 * 为什么需要：安装/更新/卸载的某些路径会删掉或改名 Run 值，安装路径变化也会让旧值失效，
 * 而用户的选择此前只存在那条注册表项里，丢了就永远读回 false。现在 prefs.json 留了一份，
 * 启动时发现「偏好为开但系统项没了」就补回。
 *
 * 只在安装版执行：开发版写自启会指向 node_modules 里的 electron.exe，没有意义还污染用户注册表。
 */
function reconcileAutostart(): void {
  if (!app.isPackaged || process.platform !== 'win32') return
  const pref = getPrefs().autoStart
  const osOn = readAutostart()
  if (pref === true && !osOn) {
    const real = applyAutostart(true)
    startupLog(`autostart: restore pref=true os=false -> ${real}`)
  } else if (pref === false && osOn) {
    const real = applyAutostart(false)
    startupLog(`autostart: clear pref=false os=true -> ${real}`)
  } else if (pref === undefined && osOn) {
    // 本功能引入前的老用户：系统里本来就是开，记下来，以后更新丢了能恢复
    patchPrefs({ autoStart: true })
    startupLog('autostart: adopt os=true into prefs')
  } else {
    startupLog(`autostart: ok pref=${String(pref)} os=${osOn}`)
  }
}
