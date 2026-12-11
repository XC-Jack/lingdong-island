import { app, BrowserWindow, ipcMain } from 'electron'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { AVOID_MODES, CLOCK_FORMATS, ISLAND_THEMES, SCHEDULE_REMIND_EVERY, SHORTCUT_PAGES } from '../shared/types'
import type {
  AvoidMode,
  ClearInk,
  ClockFormat,
  IslandTheme,
  ScheduleRemindEvery,
  ShortcutMap,
  WidgetSizes
} from '../shared/types'

/** 收起态可裁剪组件的键（与 App.tsx 的 COLLAPSED_KEYS 保持一致） */
const COLLAPSED_KEYS = ['clock', 'battery', 'net', 'todo', 'bell'] as const
type CollapsedKey = (typeof COLLAPSED_KEYS)[number]

/** 收起态组件的默认顺序（美化-02）：电量 → 时钟 → 网络 → 待办 → 铃铛 */
const DEFAULT_ORDER: CollapsedKey[] = ['battery', 'clock', 'net', 'todo', 'bell']

interface PagesCustom {
  pages: number[]
  collapsed: Record<CollapsedKey, boolean>
  /** 收起态组件从左到右的顺序（美化-02）；缺失/不合法一律回落默认 */
  order: CollapsedKey[]
}

interface PrefsShape {
  pagesCustom?: PagesCustom
  shelfView?: string
  /**
   * 随手记页一次性补入标记（SPEC-quick-notes）。
   * 老用户的 pages 只可能到 3，升级后补上第 5 页（索引 4）；
   * 用户自己关掉后不再自动出现。缺字段视为「还没补过」。
   */
  noteIntro?: boolean
  /**
   * 全屏避让策略（SPEC-avoid-mode-and-latency）。缺失 = `maximized`
   * （最大化与真全屏都避让，等于引入本字段之前的既有行为）。
   */
  avoidMode?: AvoidMode
  /**
   * 时钟显示档位（SPEC-clock-date-format）。缺失 = `time`（仅时间），
   * 与引入该字段之前的行为一致。
   */
  clockFormat?: ClockFormat
  /**
   * 日程重复提醒间隔（SPEC-schedule-repeat-remind，分钟）：
   * 0 = 只到点提醒一次，5/10/15/30 = 未完成时按间隔补提醒。
   * 缺失 / 非法 = 默认 10。
   */
  scheduleRemindEvery?: ScheduleRemindEvery
  /**
   * 岛的主题（SPEC-island-themes）。缺失 = `glass-light`（用户选定的默认）。
   * 与其它字段一样不在缺失时写盘，这样以后改默认主题，老用户能跟着变。
   */
  islandTheme?: IslandTheme
  /**
   * 透明玻璃的文字颜色（SPEC-glass-clear-ink-option）。缺失 = `dark`（深色文字）。
   * 与其它字段一样缺失时不写盘；只对 `glass-clear` 主题有意义，其它主题忽略。
   */
  islandClearInk?: ClearInk
  /**
   * 各组件全局快捷键（SPEC-page-shortcuts），键见 SHORTCUT_PAGES、值是 Electron accelerator。
   * 只存用户显式设置的值；缺失 = 各组件自己的默认（目前只有随手记默认 Control+Alt+N）。
   * 值为 `null` = 用户明确不要快捷键（不回落默认）。
   * 旧版单条 `quickNoteShortcut` 在 load() 里迁移到 shortcuts.notes。
   */
  shortcuts?: ShortcutMap
  /**
   * 组件网格各卡尺寸（SPEC-widget-sizes）。键 = 页面索引字符串，缺失 = sm。
   * 放在顶层而不是 pagesCustom：设置窗口写页面顺序时会整体替换 pagesCustom，
   * 合进去会把尺寸静默清掉。只存 md/lg，选回小卡时删除对应键。
   */
  widgetSizes?: WidgetSizes
  /**
   * 通知是否进岛（SPEC-preview-feedback-2 起改为一个总开关）。
   * 缺失/true = 进岛；false = 所有应用的通知都不进岛（列表/红点/横幅），系统通知中心不动。
   */
  notifyInIsland?: boolean
  /**
   * 开机自启的用户选择（SPEC-autostart-persist）。
   * 与其它偏好的区别：它同时对应一条系统注册表项，注册表项会被卸载/改名/换路径弄丢，
   * 所以这里留一份，安装版启动时据此对账恢复。缺失 = 本功能引入前的老数据。
   */
  autoStart?: boolean
}

/** 页面索引的合法上限：0 待办 / 1 置物架 / 2 通知 / 3 日程 / 4 随手记 */
const MAX_PAGE_INDEX = 4
/** 随手记页索引（SPEC-quick-notes） */
const NOTE_PAGE = 4

const EMPTY: PrefsShape = {}

let file: string

/**
 * 规整收起态组件顺序（美化-02）：只保留合法键并去重，再把缺失的键按默认顺序补到末尾。
 * 为什么必须补全而不是丢弃：顺序数组是「渲染清单」——少一个键就等于该组件永远不显示，
 * 用户升级（旧 prefs 没有 order）或手改坏了也不该丢掉组件，宁可按默认位置补回。
 */
function normalizeOrder(v: unknown): CollapsedKey[] {
  const arr = Array.isArray(v) ? v : []
  const seen = new Set<CollapsedKey>()
  const out: CollapsedKey[] = []
  for (const item of arr) {
    if (typeof item === 'string' && (COLLAPSED_KEYS as readonly string[]).includes(item)) {
      const k = item as CollapsedKey
      if (!seen.has(k)) {
        seen.add(k)
        out.push(k)
      }
    }
  }
  for (const k of DEFAULT_ORDER) if (!seen.has(k)) out.push(k)
  return out
}

/** 校验并规整 pagesCustom；不合法一律返回 undefined（调用方回落默认） */
function normalizePagesCustom(v: unknown): PagesCustom | undefined {
  if (!v || typeof v !== 'object') return undefined
  const raw = v as Partial<PagesCustom>
  // 顺序即用户自定义的页面顺序（US-032 反馈）：只做去重 + 范围校验 + 非空，不排序。
  const pages = Array.isArray(raw.pages)
    ? [...new Set(raw.pages.filter((n) => Number.isInteger(n) && n >= 0 && n <= MAX_PAGE_INDEX))]
    : []
  if (pages.length === 0) return undefined
  const collapsed: Record<CollapsedKey, boolean> = {
    clock: true,
    battery: true,
    net: true,
    todo: true,
    bell: true
  }
  if (raw.collapsed && typeof raw.collapsed === 'object') {
    const c = raw.collapsed as Record<string, unknown>
    for (const k of COLLAPSED_KEYS) {
      if (typeof c[k] === 'boolean') collapsed[k] = c[k] as boolean
    }
  }
  const order = normalizeOrder((raw as { order?: unknown }).order)
  return { pages, collapsed, order }
}

/** 置物架视图记忆（US-037）：只剩大图标/列表两种；旧值 md/sm 或不合法返回
    undefined（调用方回落默认 lg；用户 2026-11-24 要求移除中/小图标并改为切换键） */
function normalizeShelfView(v: unknown): string | undefined {
  return v === 'lg' || v === 'list' ? v : undefined
}

/** 校验避让策略；非法/缺失一律返回 undefined（调用方回落默认 maximized） */
function normalizeAvoidMode(v: unknown): AvoidMode | undefined {
  return typeof v === 'string' && (AVOID_MODES as readonly string[]).includes(v) ? (v as AvoidMode) : undefined
}

/** 时钟显示档位（SPEC-clock-date-format）：白名单，手改坏了按缺失处理（= 仅时间） */
function normalizeClockFormat(v: unknown): ClockFormat | undefined {
  return typeof v === 'string' && (CLOCK_FORMATS as readonly string[]).includes(v)
    ? (v as ClockFormat)
    : undefined
}

/** 日程重复提醒间隔（SPEC-schedule-repeat-remind）：白名单，非法按缺失处理（= 默认 10 分钟） */
function normalizeScheduleRemindEvery(v: unknown): ScheduleRemindEvery | undefined {
  return typeof v === 'number' && (SCHEDULE_REMIND_EVERY as readonly number[]).includes(v)
    ? (v as ScheduleRemindEvery)
    : undefined
}

/** 主题（SPEC-island-themes）：白名单，手改坏了按缺失处理（= 默认亮色玻璃） */
function normalizeIslandTheme(v: unknown): IslandTheme | undefined {
  return typeof v === 'string' && (ISLAND_THEMES as readonly string[]).includes(v)
    ? (v as IslandTheme)
    : undefined
}

/** 透明玻璃的文字颜色（SPEC-glass-clear-ink-option）：只认 dark/light，其它值按缺失处理 */
function normalizeClearInk(v: unknown): ClearInk | undefined {
  return v === 'dark' || v === 'light' ? v : undefined
}

/**
 * 组件全局快捷键（SPEC-page-shortcuts）：只做「格式不崩」的宽松校验，
 * 是否被其它程序占用由主进程 `globalShortcut.register` 判定。空串 / 非法 = 删除字段（回默认）。
 * 允许 `Control+Alt+N`、`F8`、`Control+Shift+J` 这类写法；最多 5 段。
 * 主进程设置快捷键时也用它校验入参，所以导出。
 */
export function normalizeAccelerator(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  if (!s || s.length > 40) return undefined
  const parts = s.split('+')
  if (parts.length > 5 || parts.some((p) => !/^[A-Za-z0-9]+$/.test(p))) return undefined
  return s
}

/** 规整快捷键表（SPEC-page-shortcuts）：只保留 SHORTCUT_PAGES 里的键与合法 accelerator */
function normalizeShortcuts(v: unknown): ShortcutMap | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const src = v as Record<string, unknown>
  const out: ShortcutMap = {}
  for (const def of SHORTCUT_PAGES) {
    // null 是有效值：用户明确关掉这条快捷键，不能当缺失回落默认
    if (src[def.key] === null) {
      out[def.key] = null
      continue
    }
    const accel = normalizeAccelerator(src[def.key])
    if (accel) out[def.key] = accel
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 规整组件尺寸表（SPEC-widget-sizes）：键只收 0..4 的页面索引，值只收 md/lg。
 * sm 不落盘（缺失即 sm），空表返回 undefined，调用方据此删除字段。
 * prefs.json 是明文文件，手改出非法键/值时静默丢掉而不是抛错。
 */
function normalizeWidgetSizes(v: unknown): WidgetSizes | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const out: WidgetSizes = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!/^\d+$/.test(k)) continue
    const n = Number(k)
    if (!Number.isInteger(n) || n < 0 || n > MAX_PAGE_INDEX) continue
    if (val !== 'md' && val !== 'lg') continue
    out[k] = val
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function load(): PrefsShape {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as PrefsShape
    const out: PrefsShape = {}
    const pc = normalizePagesCustom(parsed.pagesCustom)
    if (pc) out.pagesCustom = pc
    const sv = normalizeShelfView(parsed.shelfView)
    if (sv) out.shelfView = sv
    // noteIntro 必须原样带出去：prefs:set 是「load → 改 → save」，
    // 这里丢了标记，下一次任何偏好写入就会把「已补过随手记页」的事实抹掉，
    // 用户手动关掉的随手记页会再次冒出来。
    if (parsed.noteIntro === true) out.noteIntro = true
    const am = normalizeAvoidMode(parsed.avoidMode)
    if (am) out.avoidMode = am
    const cf = normalizeClockFormat(parsed.clockFormat)
    if (cf) out.clockFormat = cf
    // 日程重复提醒（SPEC-schedule-repeat-remind）：白名单外的值按默认 10 分钟
    out.scheduleRemindEvery = normalizeScheduleRemindEvery(parsed.scheduleRemindEvery) ?? 10
    const th = normalizeIslandTheme(parsed.islandTheme)
    if (th) out.islandTheme = th
    const ci = normalizeClearInk(parsed.islandClearInk)
    if (ci) out.islandClearInk = ci
    const shortcuts = normalizeShortcuts(parsed.shortcuts)
    if (shortcuts) out.shortcuts = shortcuts
    const ws = normalizeWidgetSizes(parsed.widgetSizes)
    if (ws) out.widgetSizes = ws
    if (typeof parsed.notifyInIsland === 'boolean') out.notifyInIsland = parsed.notifyInIsland
    if (typeof parsed.autoStart === 'boolean') out.autoStart = parsed.autoStart
    // 兼容本轮早先的单条字段（分支内试过）：有旧值且没有新表时迁移到 notes。
    // 不主动写盘；下一次任何偏好写入会按新结构落盘、旧字段随之消失。
    if (!shortcuts) {
      const legacy = normalizeAccelerator((parsed as { quickNoteShortcut?: unknown }).quickNoteShortcut)
      if (legacy) out.shortcuts = { notes: legacy }
    }
    return out
  } catch {
    return { ...EMPTY }
  }
}

function save(data: PrefsShape): void {
  writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
}

/**
 * 偏好变更广播（SPEC-settings-shell）：设置窗口和岛是两个独立的渲染进程，
 * 一边改了另一边必须当场跟上（改设置窗口里的勾选，岛上的组件立刻变）。
 * 用 BrowserWindow.getAllWindows() 而不是只发给主窗口——设置窗口也是其中一个。
 */
function broadcastPrefs(data: PrefsShape): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('prefs:changed', data)
  }
}

/**
 * 界面偏好存储（US-032 页面自定义）：JSON 文件持久化在 userData 目录。
 * 为什么不用渲染层 localStorage：本机实测 file:// 来源的 localStorage 跨进程重启会丢失
 * （写入后优雅退出再启动读回为 null），页面裁剪偏好必须跨重启保留，故走主进程文件。
 */
/**
 * 老用户一次性补上随手记页（SPEC-quick-notes）：
 * 有 pagesCustom、还没补过、当前没勾随手记 → 追加到页面列表末尾并落 noteIntro 标记。
 * 全新安装由渲染层 defaultPagesCustom 直接带上第 5 页，不走这里。
 */
function migrateNotePage(): void {
  const data = load()
  if (data.noteIntro === true) return
  if (!data.pagesCustom) return
  if (data.pagesCustom.pages.includes(NOTE_PAGE)) {
    data.noteIntro = true
    save(data)
    return
  }
  data.pagesCustom = { ...data.pagesCustom, pages: [...data.pagesCustom.pages, NOTE_PAGE] }
  data.noteIntro = true
  save(data)
  console.log('[prefs] 已为老用户补上随手记页（第 5 页）')
}

export function setupPrefsStore(): void {
  file = join(app.getPath('userData'), 'prefs.json')
  mkdirSync(app.getPath('userData'), { recursive: true })

  migrateNotePage()

  ipcMain.handle('prefs:get', (): PrefsShape => load())

  ipcMain.handle('prefs:set', (_e, payload: unknown): PrefsShape => {
    const data = applyPatch(payload)
    if (data) {
      broadcastPrefs(data)
      // 主进程内部的订阅者也要收到（如开关自启后，主进程自己也要跟着对账）。
      emitPrefsWritten(data)
    }
    return load()
  })
}

/**
 * 落盘一批偏好字段并返回新状态；**没有实际变化时返回 null**。
 *
 * 为什么从 `prefs:set` 的处理函数里抽出来：主进程自己也要写偏好
 * （开机自启对账、快捷键注册结果回写），走不了 IPC。抽成一个函数，
 * 两条路都走同一份校验与落盘逻辑，不会出现「渲染层写的能校验、主进程写的忘了校验」。
 */
function applyPatch(payload: unknown): PrefsShape | null {
  const data = load()
  // 快照一份用于事后比较（load() 每次返回新对象，直接引用会被后续赋值改掉）
  const before = JSON.stringify(data)
  const { pagesCustom, shelfView, noteIntro, avoidMode, clockFormat, scheduleRemindEvery, islandTheme, islandClearInk, shortcuts, widgetSizes, notifyInIsland, autoStart } =
    (payload ?? {}) as {
      pagesCustom?: unknown
      shelfView?: unknown
      noteIntro?: unknown
      avoidMode?: unknown
      clockFormat?: unknown
      scheduleRemindEvery?: unknown
      islandTheme?: unknown
      islandClearInk?: unknown
      shortcuts?: unknown
      widgetSizes?: unknown
      notifyInIsland?: unknown
      autoStart?: unknown
    }
  const pc = normalizePagesCustom(pagesCustom)
  if (pc) data.pagesCustom = pc
  else if (pagesCustom !== undefined) delete data.pagesCustom // 显式传 pagesCustom 才动它，未传保持原值
  const sv = normalizeShelfView(shelfView)
  if (sv) data.shelfView = sv
  else if (shelfView !== undefined) delete data.shelfView
  if (typeof noteIntro === 'boolean') {
    if (noteIntro) data.noteIntro = true
    else delete data.noteIntro
  }
  const am = normalizeAvoidMode(avoidMode)
  if (am) data.avoidMode = am
  else if (avoidMode !== undefined) delete data.avoidMode
  const cf = normalizeClockFormat(clockFormat)
  if (cf) data.clockFormat = cf
  else if (clockFormat !== undefined) delete data.clockFormat
  const sre = normalizeScheduleRemindEvery(scheduleRemindEvery)
  if (sre !== undefined) data.scheduleRemindEvery = sre
  else if (scheduleRemindEvery !== undefined) delete data.scheduleRemindEvery
  const th = normalizeIslandTheme(islandTheme)
  if (th) data.islandTheme = th
  else if (islandTheme !== undefined) delete data.islandTheme
  const ci = normalizeClearInk(islandClearInk)
  if (ci) data.islandClearInk = ci
  else if (islandClearInk !== undefined) delete data.islandClearInk
  // 整表替换：传了 shortcuts 就按它重写（缺的键 = 回各自默认）；没传则保持原值
  if (shortcuts !== undefined) {
    const next = normalizeShortcuts(shortcuts)
    if (next) data.shortcuts = next
    else delete data.shortcuts
  }
  // 通知总开关（SPEC-preview-feedback-2）：明确传布尔才改；缺省视为开
  if (typeof notifyInIsland === 'boolean') data.notifyInIsland = notifyInIsland
  else if (notifyInIsland !== undefined) delete data.notifyInIsland
  // 开机自启选择（SPEC-autostart-persist）：明确传布尔才改，prefs 里留一份供启动对账
  if (typeof autoStart === 'boolean') data.autoStart = autoStart
  else if (autoStart !== undefined) delete data.autoStart
  // 整表替换：传了 widgetSizes 就按它重写；空表 = 全部回到小卡
  if (widgetSizes !== undefined) {
    const next = normalizeWidgetSizes(widgetSizes)
    if (next) data.widgetSizes = next
    else delete data.widgetSizes
  }
  save(data)
  return JSON.stringify(before) !== JSON.stringify(data) ? data : null
}

/** 主进程内部读偏好 */
export function getPrefs(): PrefsShape {
  return load()
}

/**
 * 主进程内部写偏好。
 *
 * 与 `prefs:set` 的差别：这里**一定**把变化广播出去，而且主进程自己的订阅者
 * （`onPrefsWritten`）也会收到，让岛和设置窗口当场跟上。
 */
export function patchPrefs(payload: Partial<PrefsShape>): PrefsShape {
  const data = applyPatch(payload)
  if (data) {
    broadcastPrefs(data)
    emitPrefsWritten(data)
  }
  return load()
}

/** 主进程内部的偏好写入监听者 */
const writtenCbs: ((p: PrefsShape) => void)[] = []

function emitPrefsWritten(p: PrefsShape): void {
  for (const cb of writtenCbs) cb(p)
}

/**
 * 订阅主进程内部的偏好写入。
 * 只回调**真正变化过**的写入，与 `prefs:changed` 广播同源。
 */
export function onPrefsWritten(cb: (p: PrefsShape) => void): void {
  writtenCbs.push(cb)
}
