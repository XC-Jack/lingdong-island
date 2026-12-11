/** 单条待办（主进程与渲染进程共用） */
export interface Todo {
  id: string
  text: string
  done: boolean
  /** 创建时间戳（毫秒） */
  createdAt: number
}

/** 一条随手记（SPEC-quick-notes，主进程与渲染进程共用） */
export interface Note {
  id: string
  text: string
  /** 创建时间戳（毫秒）。编辑正文不改这个时间 */
  createdAt: number
  /** 是否置顶（SPEC-quick-notes-polish）；旧数据缺字段按 false 处理，不需要迁移 */
  pinned?: boolean
}

/** 置物架里暂存的一个文件（主进程与渲染进程共用） */
export interface ShelfItem {
  id: string
  /** 文件完整路径 */
  path: string
  /** 显示名（文件名） */
  name: string
  /** 文件大小（字节） */
  size: number
  /** 拖入时间戳（毫秒） */
  addedAt: number
  /**
   * 原文件是否已经不在了（被移走/删除）。
   * 运行时由主进程查文件系统算出，**不写进 shelf.json**，读盘时一律视为 false。
   */
  missing?: boolean
}

/** 打开置物架条目的结果（结构化返回，避免把英文系统报错直接甩给用户） */
export interface ShelfOpenResult {
  /** 是否成功打开 */
  ok: boolean
  /** 失败原因分类：missing=文件已不在；empty=路径为空；failed=系统打开失败 */
  reason: 'ok' | 'missing' | 'empty' | 'failed'
  /** 系统返回的原始英文错误（仅在 reason==='failed' 时有值，只用于日志/兜底展示） */
  detail?: string
}

/** 「在文件夹中显示」的结果 */
export interface ShelfRevealResult {
  ok: boolean
  reason: 'ok' | 'missing' | 'empty'
}

/**
 * 组件网格卡片尺寸（SPEC-widget-sizes，2026-11-29）。
 * sm = 1 列 × 1 行（现状）／md = 2 列 × 1 行／lg = 2 列 × 2 行。
 * ⚠️ 已落盘的值不能改名，否则用户选择会静默丢失。
 */
export const WIDGET_SIZES = ['sm', 'md', 'lg'] as const
export type WidgetSize = (typeof WIDGET_SIZES)[number]

/**
 * 各组件卡的尺寸偏好：键 = 页面索引字符串（'0'..'4'），缺失 = sm。
 * 只存非 sm 的项（spec：prefs 里不堆默认值）。放在 prefs 顶层而不是 pagesCustom 里，
 * 因为设置窗口写 pagesCustom 时只带 pages/collapsed/order，合进去会被整体覆盖。
 */
export type WidgetSizes = Record<string, WidgetSize>

/**
 * 可配全局快捷键的组件（SPEC-page-shortcuts，2026-11-28 用户第二轮澄清）。
 *
 * 用户原话：「整体的快捷键，快捷键可以给每个组件设置，单独弄一块是快捷键的，
 * 五个组件都可以弄快捷，只是默认都没有设置，只有便签设置了」。
 * key 存 prefs.shortcuts；page 是岛内页面索引；defaultAccelerator 只有随手记有。
 */
export type ShortcutKey = 'todo' | 'shelf' | 'notify' | 'schedule' | 'notes' | 'quick'

export interface ShortcutPageDef {
  key: ShortcutKey
  /** 岛内页面索引；-1 = 不对应页面（如「快速记一条」），始终启用 */
  page: number
  label: string
  defaultAccelerator?: string
  /** 设置页里这一行下方的说明；缺省时用「在任意界面按下，直接打开…」 */
  hint?: string
}

export const SHORTCUT_PAGES: ShortcutPageDef[] = [
  { key: 'todo', page: 0, label: '待办' },
  { key: 'shelf', page: 1, label: '置物架' },
  { key: 'notify', page: 2, label: '通知' },
  { key: 'schedule', page: 3, label: '日程' },
  // 默认只给随手记一条；其余四个默认为「未设置」
  { key: 'notes', page: 4, label: '随手记', defaultAccelerator: 'Control+Alt+N' },
  // 快速记一条（SPEC-quick-capture）：不展开岛，直接弹极简输入框
  {
    key: 'quick',
    page: -1,
    label: '快速记一条',
    defaultAccelerator: 'Control+Alt+Space',
    hint: '在任意界面按下，弹出极简输入框；回车存为今天的日程，Esc 取消'
  }
]

/**
 * 用户显式设置的快捷键：
 * - 字符串 = 用户设置的组合键；
 * - `null` = 用户明确「不要快捷键」（不能回落到默认，见用户 2026-11-28「不要强制有快捷键」）；
 * - 缺失 = 各组件自己的默认（见 SHORTCUT_PAGES）。
 */
export type ShortcutMap = Partial<Record<ShortcutKey, string | null>>

/**
 * 设置窗口的左导航分区（SPEC-settings-shell）。
 * general=常规（自启/版本/数据目录）、shortcuts=快捷键（SPEC-page-shortcuts，六个组件各一条）、
 * appearance=外观（SPEC-settings-theme，换岛的主题）、pages=页面管理（US-032 能力搬过来）、
 * focus=专注·喝水（占位）、about=关于（SPEC-settings-about）
 */
/**
 * 分区清单必须与类型同一处维护：主进程 openSettings 用它校验菜单/外部传入的分区名，
 * 漏加一次就会出现「菜单点了却落在常规」（2026-11-24 加「外观」时踩过）。
 */
export const SETTINGS_SECTIONS = ['general', 'shortcuts', 'appearance', 'pages', 'focus', 'about'] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

/**
 * 全屏避让策略（SPEC-avoid-mode-and-latency）。
 *
 * maximized=前台窗口最大化或真全屏都隐藏岛（默认，等于历史行为）；
 * fullscreen=只有真全屏才隐藏，最大化窗口保留岛；
 * off=一律不隐藏。
 *
 * 为什么放在 shared：主进程 prefsStore 落盘前要校验这个值（`prefs:set` 的 payload
 * 是渲染层传来的任意值），设置窗口也要按同一份清单渲染三档。
 * ⚠️ 已落盘的值不能改名，否则用户的选择会静默丢失。
 */
export const AVOID_MODES = ['maximized', 'fullscreen', 'off'] as const
export type AvoidMode = (typeof AVOID_MODES)[number]

/** 设置窗口「常规」页要显示的本机信息 */
export interface AppInfo {
  /** package.json 的 version（打包版显示安装版本，dev 下是工程版本） */
  version: string
  /** 用户数据目录绝对路径（%APPDATA%\lingdong-island） */
  userData: string
}

/**
 * 透明玻璃主题的文字颜色（SPEC-glass-clear-ink-option，2026-11-29）。
 * dark=深色文字（默认，白色页面上可读）／light=白色文字（主题最初的观感，深色壁纸上可读）。
 * 只对 `glass-clear` 有意义，其它主题忽略；值直接作为 `<html data-clear-ink>`。
 * ⚠️ 已落盘的值不能改名。
 */
export type ClearInk = 'dark' | 'light'

/** 时钟显示档位（SPEC-clock-date-format）：仅时间 / 日期+时间 / 日期+星期+时间 */
export type ClockFormat = 'time' | 'date' | 'dateWeek'
export const CLOCK_FORMATS: ClockFormat[] = ['time', 'date', 'dateWeek']

/**
 * 日程重复规则（SPEC-repeat-schedule，2026-11-30）。
 * daily=每天；weekly=每周同一天；monthly=每月同一号（目标月没有这一天时取月末）。
 * none=不重复。旧数据缺失按 none。
 * ⚠️ 已落盘的值不能改名。
 */
export type ScheduleRepeat = 'none' | 'daily' | 'weekly' | 'monthly'
export const SCHEDULE_REPEATS: ScheduleRepeat[] = ['none', 'daily', 'weekly', 'monthly']

/**
 * 日程重复提醒间隔（分钟，SPEC-schedule-repeat-remind）：
 * 0 = 只到点提醒一次；其余 = 未完成时每隔这么多分钟补提醒。默认 10。
 */
export type ScheduleRemindEvery = 0 | 5 | 10 | 15 | 30
export const SCHEDULE_REMIND_EVERY: ScheduleRemindEvery[] = [0, 5, 10, 15, 30]
/** 缺失 / 非法值回落值（主进程与设置页共用） */
export const DEFAULT_SCHEDULE_REMIND_EVERY: ScheduleRemindEvery = 10

/**
 * 岛的主题（SPEC-island-themes）。
 * glass-light=亮色乳白玻璃（默认，用户 2026-11-24 选定）／glass-dark=暗色玻璃
 * （2026-11-25 由「纯黑玻璃」重做为真透视半透明玻璃，SPEC-glass-dark-liquid）／
 * mono=纯黑极简／glass-clear=透明玻璃（SPEC-glass-clear，2026-11-25 新增，玻璃不染色）。
 * 值直接作为 `<html data-theme>` 的取值，渲染层的 CSS 按它取变量。
 * ⚠️ 已落盘的值不能改名，否则用户的选择会静默丢失。
 */
export const ISLAND_THEMES = ['glass-light', 'glass-dark', 'mono', 'glass-clear'] as const
export type IslandTheme = (typeof ISLAND_THEMES)[number]

/**
 * 自动更新状态（SPEC-auto-update）。主进程维护唯一一份，设置页订阅广播。
 *
 * 设计要点：只有一个单向状态机，渲染层不自己推断「有没有新版」，
 * 避免「按钮说能更、实际没有下载文件」这类状态漂移。
 */
export type UpdateStage =
  /** 还没检查过 */
  | 'idle'
  /** 正在检查 */
  | 'checking'
  /** 已是最新 */
  | 'none'
  /** 发现新版本，等用户点下载 */
  | 'available'
  /** 正在下载 */
  | 'downloading'
  /** 用户暂停了下载（继续会从头开始，electron-updater 不支持断点续传） */
  | 'paused'
  /** 下载完成，等用户点重启安装 */
  | 'ready'
  /** 检查或下载失败 */
  | 'error'
  /** 当前形态不支持（开发版未打包） */
  | 'unsupported'

export interface UpdateState {
  stage: UpdateStage
  /** 当前已安装版本（app.getVersion()） */
  current: string
  /** 可用的新版本号（stage=available/downloading/ready 时有值） */
  version?: string
  /** 下载进度 0–100（stage=downloading/ready 时有值） */
  percent?: number
  /** 最近一次完成检查的时间戳（毫秒），用于显示「几点检查的」 */
  checkedAt?: number
  /** 失败或不可用原因（中文短语，界面直接显示） */
  message?: string
  /** 原始错误文本，只用于排查 */
  detail?: string
}

/**
 * 「直接下载」可选的目标浏览器（SPEC-pick-download-browser）。
 * 只把展示所需字段交给渲染层，命令行模板留在主进程。
 */
export interface BrowserChoice {
  /** 可执行文件路径，作为选择 id（主进程会再次校验） */
  id: string
  name: string
  /** 是否为系统默认浏览器 */
  isDefault: boolean
}
