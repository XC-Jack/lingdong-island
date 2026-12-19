import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ISLAND_THEMES } from '../../shared/types'
import type { Note, Todo, ShelfItem, MusicState, MusicCommand, LyricResult, ClockFormat, UpdateState, IslandTheme, WidgetSize, WidgetSizes, ScheduleRepeat } from '../../shared/types'
import Pet from './pet/Pet'
/* 第四套主题「透明玻璃」的 3D 贴纸（SPEC-glass-clear）。
   Fluent Emoji 3D 四张（MIT，见 assets/stickers/LICENSE.md）+ 自绘的矢量文件夹。 */
import stickerTodo from './assets/stickers/check.png'
import stickerShelf from './assets/stickers/folder.svg'
import stickerBell from './assets/stickers/bell.png'
import stickerCal from './assets/stickers/cal.png'
import stickerMusic from './assets/stickers/hp.png'
import stickerNote from './assets/stickers/note.svg'

/** 按页面序号取贴纸：待办/置物架/通知/日程/音乐/随手记 */
const WIDGET_STICKERS = [stickerTodo, stickerShelf, stickerBell, stickerCal, stickerMusic, stickerNote]
/** 渲染层整体缩放（styles.css `.app` 的 zoom）。getBoundingClientRect 是屏幕 px，样式写的是布局 px */
const ZOOM = 0.75
/**
 * 形态补间的缓动（与主进程 `morphTick` 同一条 smoothstep）。
 * 两头慢：第一帧只走 1~2px，窗口和岛不会在开头互相甩开。
 */
const morphEase = (t: number): number => t * t * (3 - 2 * t)

/**
 * 把岛临时钳在当前窗口内，等主进程 setBounds 跟上（跨进程通常 1~2 帧）。
 *
 * 场景：渲染层这一帧已经按最终尺寸画好，窗口还要等 IPC 才改。若不钳制，岛会比窗口大，
 * 右边/下边被 `.island { overflow:hidden }` 之外的窗口边界裁掉（音乐页点「词」实测裁 147×50px）。
 * 返回取消函数；最多等 1 秒，主进程异常时也会释放，避免永久变形。
 */
function clampIslandToWindow(el: HTMLElement, targetW: number, targetH: number): () => void {
  const winW = window.innerWidth
  const winH = window.innerHeight
  const clampW = targetW > 0 && winW < targetW - 1
  const clampH = targetH > 0 && winH < targetH - 1
  if (!clampW && !clampH) return () => {}
  if (clampW) {
    el.style.width = `${winW / ZOOM}px`
    el.style.minWidth = '0'
  }
  if (clampH) {
    el.style.height = `${winH / ZOOM}px`
    // `.island.expanded` 的 min-height:150 会顶住钳制后的高度（实测仍溢出 37px）
    el.style.minHeight = '0'
  }
  const startedAt = performance.now()
  let raf = 0
  const release = (): void => {
    const wOk = !clampW || window.innerWidth >= targetW - 1
    const hOk = !clampH || window.innerHeight >= targetH - 1
    if ((wOk && hOk) || performance.now() - startedAt > 1000) {
      if (clampW) {
        el.style.width = ''
        el.style.minWidth = ''
      }
      if (clampH) {
        el.style.height = ''
        el.style.minHeight = ''
      }
      return
    }
    raf = window.requestAnimationFrame(release)
  }
  raf = window.requestAnimationFrame(release)
  return () => {
    window.cancelAnimationFrame(raf)
    if (clampW) {
      el.style.width = ''
      el.style.minWidth = ''
    }
    if (clampH) {
      el.style.height = ''
      el.style.minHeight = ''
    }
  }
}
/**
 * 组件网格拖动的起拖阈值（SPEC-widget-drag）。
 * 按下后指针移动超过这个距离（屏幕 px）就进入拖动；不移动直接松手 = 点击打开组件。
 * 6 屏幕 px（≈8 布局 px）：比手抖幅度大，又小到「一拖就走」，不用先按住等。
 */
const GRID_DRAG_SLOP = 6

/**
 * 拖到网格上下边缘多少布局 px 内，直接插到最前 / 最后（SPEC-widget-sizes，2026-11-29）。
 * 混排拖动按「指针落在哪张卡上」定落点，往上拖到最顶时若指针停在第二张卡上，
 * 就只能换到第二位；边缘吸附让「拖到最顶 = 第一位」，不用先精确对准第一张卡。
 * 仅在混排（有中/大卡）生效；全小卡保持「hover 哪张落哪张」的原手感。
 */
const GRID_EDGE_INSERT = 28

/**
 * 长按多久进入组件编辑态（SPEC-widget-sizes，2026-11-29）。
 * 与 iOS 主屏一致：350ms 足够区别于点击，又不至于等得烦。
 * 期间指针移动超过 GRID_DRAG_SLOP 就改判为拖动，不再进入编辑态。
 */
const GRID_HOLD_MS = 350

/**
 * 一次组件网格拖动会话（SPEC-widget-drag）。
 * 开始时快照一次布局，之后全程不再读 DOM 布局——读 rect 会强制重排，
 * 每帧读一次在 125Hz 鼠标下就是每秒上百次重排，必卡。
 */
interface GridDragSession {
  /** 被拖的页面 id */
  page: number
  /** 它拖动前所在的槽位号 */
  fromSlot: number
  /** 按槽位顺序的卡片元素，全程不变 */
  cards: HTMLElement[]
  /** 按槽位顺序的页面 id，与 cards 一一对应 */
  pages: number[]
  /** 槽位屏幕矩形快照（判断落点用，不触发重排） */
  rects: { left: number; top: number; right: number; bottom: number }[]
  /** 槽位布局偏移（layout px，算让位位移用） */
  offsets: { x: number; y: number }[]
  /** 按下点（屏幕 px），所有位移相对它算 */
  originX: number
  originY: number
  /** 最新光标位置（屏幕 px），由 rAF 合并后消费 */
  lastX: number
  lastY: number
  /** 当前落点槽位 */
  slot: number
  /** 已排队的 rAF 句柄；0 = 没有 */
  raf: number
  /** 网格里是否有中/大卡（SPEC-widget-sizes）：有则用「跟手 + 落点高亮」的降级预览 */
  mixed: boolean
  /** 滚动容器；混排时拖到上下边缘要自动滚动 */
  body: HTMLElement | null
  /** 起拖时的 scrollTop，用来补偿自动滚动后卡片的视觉位移 */
  scrollTop0: number
  /**
   * 起拖时网格可滚动的最大距离（layout px）。自动滚动必须夹在这个值以内：
   * 被拖卡的 transform 会把 scrollHeight 撑大（拖得越远越大），若按实时
   * scrollHeight 滚，就会「滚动 → 卡片更远 → 又能滚更多」无限往下跑。
   */
  maxScroll0: number
  /** 自动滚动循环的 rAF 句柄；0 = 没有 */
  autoRaf: number
  /** 滚动容器起拖时的屏幕矩形：光标在容器内但落在卡片间空隙/边缘时，就近吸附到最近的槽位 */
  bodyRect: { left: number; top: number; right: number; bottom: number } | null
}

/**
 * 把 from 插到第 slot 个格子上，其余顺移。
 * 拖动预览与最终落盘共用这一份，保证「松手前看到的」和「松手后得到的」一致。
 */
function gridPreviewOrder(pages: number[], from: number, slot: number): number[] {
  const rest = pages.filter((p) => p !== from)
  const at = Math.max(0, Math.min(rest.length, slot))
  rest.splice(at, 0, from)
  return rest
}

/**
 * 主题落到 `<html data-theme>`（SPEC-island-themes / SPEC-glass-clear）。
 * CSS 里 glass-dark / mono / glass-clear 三块覆盖，glass-light 直接用 :root 的默认值，
 * 所以「非法或缺失」和「显式 glass-light」是同一个结果，不需要额外分支。
 */
function applyIslandTheme(v: unknown): IslandTheme {
  const t = (typeof v === 'string' && (ISLAND_THEMES as readonly string[]).includes(v)
    ? v
    : 'glass-light') as IslandTheme
  if (document.documentElement.dataset.theme !== t) document.documentElement.dataset.theme = t
  // 返回值给调用方同步一份 state：抓屏底图只有亮色玻璃与透明玻璃要（另外两套是不透明的）
  return t
}

/**
 * 透明玻璃的文字颜色（SPEC-glass-clear-ink-option）落到 `<html data-clear-ink>`。
 * 只有 glass-clear 的 CSS 读这个属性，所以其它主题下设置它没有任何视觉影响；
 * 缺失/非法一律当 `dark`（与偏好默认值一致）。属性写在 html 上而不是 .island 上，
 * 这样主题切换/墨色切换都只动根节点一处，岛内所有组件自动跟随。
 */
function applyIslandClearInk(v: unknown): void {
  const ink = v === 'light' ? 'light' : 'dark'
  if (document.documentElement.dataset.clearInk !== ink) {
    document.documentElement.dataset.clearInk = ink
  }
}

/** 通知页数据结构（与 preload/notifyStore 保持一致；独立声明避免跨 tsconfig project 引用） */
interface NotifyItem {
  id: number
  order: number
  /** 原始应用短名：免打扰匹配与打开来源用，不直接展示 */
  app: string
  /** 展示用可读应用名（「未知应用」兜底） */
  appLabel: string
  /** 应用图标 PNG 绝对路径（file:// 显示）；解析失败为 null（退回应用名文字徽标） */
  icon: string | null
  title: string
  body: string
  arrival: number
  /** toast 的 launch 深链（点击直达来源界面）；无属性为 null */
  launch: string | null
}

interface NotifyListResult {
  items: NotifyItem[]
  unread: number
  /** 通知总开关是否打开（false 时 items 恒为空、未读为 0） */
  enabled: boolean
  /** 已读水位（美化-04）：`item.order > lastOrder` 即未读，用来画蓝点 */
  lastOrder: number
}

/** 日程条目（与 preload/scheduleStore 保持一致） */
interface ScheduleItem {
  id: string
  text: string
  day: string // 'YYYY-MM-DD'
  time: string | null
  done: boolean
  reminded: boolean
  /** 上次提醒的毫秒时间戳；null = 还没提醒过（SPEC-schedule-repeat-remind） */
  lastRemindedAt: number | null
  /** 重复规则；旧数据按 'none'（SPEC-repeat-schedule） */
  repeat: ScheduleRepeat
  /** 重复结束日期（含当天）；null = 不限 */
  repeatUntil: string | null
  /** 每月重复锚定的几号（1-31）；只有 monthly 有值 */
  repeatDay: number | null
  createdAt: number
}

/** 重复规则的中文标签（待办页按钮、列表徽标共用，SPEC-repeat-schedule） */
function repeatLabel(repeat: ScheduleRepeat, day: string): string {
  if (repeat === 'daily') return '每天'
  if (repeat === 'weekly') {
    const [y, m, d] = day.split('-').map(Number)
    return `每周${'日一二三四五六'[new Date(y, m - 1, d).getDay()]}`
  }
  if (repeat === 'monthly') return `每月${Number(day.slice(8, 10))}日`
  return '不重复'
}

/** 空标记集合：结束日期日历不需要小蓝点 */
const NO_MARKED_DAYS: Set<string> = new Set()

/** 添加行「重复」浮层的四个档位；每周/每月按当前所选日期显示具体星期/几号 */
function repeatOptions(day: string): { value: ScheduleRepeat; label: string }[] {
  return [
    { value: 'none', label: '不重复' },
    { value: 'daily', label: '每天' },
    { value: 'weekly', label: repeatLabel('weekly', day) },
    { value: 'monthly', label: repeatLabel('monthly', day) }
  ]
}

/** 网络快照（收起态 US-005，与主进程 statusStore 保持一致；独立声明避免跨 tsconfig project 引用） */
interface WifiSnapshot {
  connected: boolean
  online: boolean
  name: string | null
  /** 连接方式：'wifi' 无线 / 'ethernet' 网线（插了网线显示网线图标，不显示 Wi-Fi 弧线） */
  kind: 'wifi' | 'ethernet'
}

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/**
 * 时钟文本（SPEC-clock-date-format）。顺序固定：日期 → 星期 → 时间
 * （用户 2026-11-18「日期第一位，其次星期，然后时间」）。
 * 日期用「M月D日」不带年份：收起态胶囊只有一行，年份没人看还占宽度；
 * 用户 2026-11-18 明确不要斜杠（「我不要斜杠，给我月日」）。
 * 不带格式参数时保持原来的 `HH:mm`，待办/日程的「已过期」比较继续用它。
 */
function formatClock(d: Date, fmt: ClockFormat = 'time'): string {
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const hm = `${hh}:${mm}`
  if (fmt === 'time') return hm
  const md = `${d.getMonth() + 1}月${d.getDate()}日`
  return fmt === 'date' ? `${md} ${hm}` : `${md} ${WEEKDAY_NAMES[d.getDay()]} ${hm}`
}

/** 本地日期键 'YYYY-MM-DD'。不能用 toISOString：那是 UTC，东八区凌晨会差一天 */
function localDayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * 时间选择面板的滚轮：一次滚动一格（SPEC-time-picker-wheel）。
 *
 * 原生列表里一格 23px + 1px 间距；Windows 滚轮一格 delta≈100，直接滚会一次跳过
 * 4 个数字（用户 2026-11-30 反馈：从 09 直接跳到 11，选不到 10）。这里接管滚轮、
 * 每次固定滚 24px，保证每一行都停得下来。React 的 onWheel 是 passive 的、
 * preventDefault 无效，必须原生监听（与置物架横向滚轮同一处理）。
 */
function useTimePopWheel(ref: React.RefObject<HTMLDivElement | null>, open: boolean): void {
  useEffect(() => {
    if (!open) return
    const root = ref.current
    if (!root) return
    const cols = Array.from(root.querySelectorAll<HTMLElement>('.time-pop-col'))
    const onWheel = (e: WheelEvent): void => {
      const col = (e.target as Element | null)?.closest?.('.time-pop-col') as HTMLElement | null
      if (!col) return
      e.preventDefault()
      const step = 24 // .time-pop-cell 高 23 + 列间距 1
      col.scrollTop += e.deltaY > 0 ? step : -step
    }
    for (const c of cols) c.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      for (const c of cols) c.removeEventListener('wheel', onWheel)
    }
  }, [ref, open])
}

/**
 * 列表滚轮一次一项（SPEC-preview-feedback-1）。
 *
 * 原生滚轮一格 delta≈100，列表一行只有 30~40px，一次会跳过 2~3 行，「过掉选不到」。
 * 这里接管 wheel：每次按「第一个子项尺寸 + 间距」走固定一格，到顶/到底夹住；
 * `wrap` 用于置物架横条——到两端绕回另一头（保留用户 2026-11-16 要求的循环）。
 * `itemSelector` 用于滚动容器的子项不是直接格子时（横条的格子包在 .shelf-grid 里）。
 */
function useStepWheel(
  ref: React.RefObject<HTMLElement | null>,
  axis: 'x' | 'y',
  revision: unknown,
  opts: { wrap?: boolean; itemSelector?: string } = {}
): void {
  const { wrap = false, itemSelector } = opts
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      const delta = axis === 'y' ? e.deltaY : Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX
      if (!delta) return
      const max = axis === 'y' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth
      if (max <= 1) return
      e.preventDefault()
      const item = (itemSelector ? el.querySelector(itemSelector) : el.firstElementChild) as HTMLElement | null
      const box = item?.parentElement ?? el
      const cs = getComputedStyle(box)
      const gap = parseFloat((axis === 'y' ? cs.rowGap : cs.columnGap) || '0') || 0
      // 用 offset* 而不是 getBoundingClientRect：岛整体 zoom 0.75，rect 是屏幕 px，
      // 而 scrollTop/scrollLeft 与计算样式的 gap 都是布局 px，混用会少滚一截。
      let step = Math.round(((axis === 'y' ? item?.offsetHeight : item?.offsetWidth) ?? 0) + gap)
      if (!Number.isFinite(step) || step < 8) step = axis === 'y' ? 34 : 70
      const dir = delta > 0 ? 1 : -1
      const cur = axis === 'y' ? el.scrollTop : el.scrollLeft
      let next = cur + dir * step
      if (wrap) {
        if (next > max) next = 0
        else if (next < 0) next = max
      } else {
        next = Math.max(0, Math.min(max, next))
      }
      if (axis === 'y') el.scrollTop = next
      else el.scrollLeft = next
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [ref, axis, revision, wrap, itemSelector])
}

/** 置物架视图的四种形态 */
type ShelfView = 'lg' | 'list'

/** 收起态可裁剪组件的键（与勾选 UI 一一对应） */
const COLLAPSED_KEYS = ['pet', 'clock', 'battery', 'net', 'todo', 'bell'] as const
type CollapsedKey = (typeof COLLAPSED_KEYS)[number]

/** 收起态组件的默认顺序（美化-02）：电量 → 岛仔 → 时钟 → 网络 → 待办 → 铃铛 */
const DEFAULT_COLLAPSED_ORDER: CollapsedKey[] = ['battery', 'pet', 'clock', 'net', 'todo', 'bell']

/** 完成度圆环的周长（r=9，2πr≈56.55）：stroke-dasharray 用它，dashoffset 按比例回退（美化-04） */
const RING_CIRC = 2 * Math.PI * 9

/**
 * 页面裁剪偏好：pages 是显示的页面索引集合，collapsed 是收起态组件开关，
 * order 是收起态组件从左到右的顺序（美化-02，用户可拖动调整）。
 */
interface PagesCustom {
  pages: number[]
  collapsed: Record<CollapsedKey, boolean>
  order: CollapsedKey[]
}

/** 默认全开（6 页 + 6 个收起态组件）+ 默认顺序 */
function defaultPagesCustom(): PagesCustom {
  return {
    pages: [0, 1, 2, 3, 4, 5],
    collapsed: { pet: true, clock: true, battery: true, net: true, todo: true, bell: true },
    order: [...DEFAULT_COLLAPSED_ORDER]
  }
}

/**
 * 规整收起态组件顺序（美化-02）：只保留合法键并去重，再把缺失的键按默认顺序补到末尾。
 * 为什么必须补全而不是丢弃：order 是「渲染清单」——少一个键该组件就永远不显示；
 * 旧版 prefs 没有 order、或用户手改坏了，都不该让组件消失，按默认位置补回即可。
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
  for (const k of DEFAULT_COLLAPSED_ORDER) if (!seen.has(k)) out.push(k)
  return out
}

/**
 * 校验并规整页面裁剪偏好（US-032 / 美化-02）。数据存主进程 userData/prefs.json（经 IPC 读写）。
 * 为什么不用渲染层 localStorage：本机实测 file:// 来源的 localStorage 跨进程重启会丢失
 * （写入后优雅退出再启动读回为 null），裁剪偏好必须跨重启保留。
 * 值不合法（手工改坏/缺字段/全空页面）一律回落默认全开。
 */
function normalizePagesCustom(v: unknown): PagesCustom | null {
  if (!v || typeof v !== 'object') return null
  const raw = v as Partial<PagesCustom>
  // 顺序即用户自定义的页面顺序（US-032 反馈）：只做去重 + 范围校验 + 非空，不排序。
  const pages = Array.isArray(raw.pages)
    ? [...new Set(raw.pages.filter((n) => Number.isInteger(n) && n >= 0 && n <= 5))]
    : []
  if (pages.length === 0) return null
  const collapsed = defaultPagesCustom().collapsed
  if (raw.collapsed && typeof raw.collapsed === 'object') {
    for (const k of COLLAPSED_KEYS) {
      if (typeof raw.collapsed[k] === 'boolean') collapsed[k] = raw.collapsed[k]
    }
  }
  return { pages, collapsed, order: normalizeOrder(raw.order) }
}

/**
 * 规整组件尺寸表（SPEC-widget-sizes）：与主进程 prefsStore 的规则保持一致——
 * 键只收 0..5，值只收 md/lg，sm 不落盘。缺失/手改坏了都当「全部小卡」。
 */
function normalizeWidgetSizes(v: unknown): WidgetSizes {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: WidgetSizes = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!/^\d+$/.test(k)) continue
    const n = Number(k)
    if (!Number.isInteger(n) || n < 0 || n > 5) continue
    if (val === 'md' || val === 'lg') out[k] = val
  }
  return out
}

/** 页面索引 → 卡片尺寸（缺失 = sm） */
function sizeOfPage(sizes: WidgetSizes, page: number): WidgetSize {
  return sizes[String(page)] ?? 'sm'
}

/**
 * 置物架视图记忆（US-037）：存主进程 prefs.json（经 prefs:get/prefs:set IPC）。
 * 为什么不用渲染层 localStorage：本机实测 file:// 来源的 localStorage 跨进程重启
 * 会丢失（写入后优雅退出再启动读回为 null，本机约束与踩坑.md:52），视图选择必须
 * 跨重启保留——与 US-032 页面裁剪同一存储通道。组件 mount 后异步回填。
 */

/** 线性小图标（stroke 继承 currentColor，替代 emoji：跨平台渲染一致、可随主题着色、任意缩放不糊） */
function IconSvg({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  )
}

/** 对勾（待办页） */
const IcoCheck = (): React.JSX.Element => (
  <IconSvg>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </IconSvg>
)

/** 分格收纳（置物架页） */
const IcoShelf = (): React.JSX.Element => (
  <IconSvg>
    <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
    <path d="M3.5 12h17M12 4v8" />
  </IconSvg>
)

/** 铃铛（通知页） */
const IcoBell = (): React.JSX.Element => (
  <IconSvg>
    <path d="M12 4a5.5 5.5 0 0 0-5.5 5.5v3l-1.4 2.4a.8.8 0 0 0 .7 1.2h12.4a.8.8 0 0 0 .7-1.2l-1.4-2.4v-3A5.5 5.5 0 0 0 12 4z" />
    <path d="M10 19a2 2 0 0 0 4 0" />
  </IconSvg>
)

/** 实心铃铛（收起态美化-01）：白色填充铃铛，贴合用户参考图（黑底白铃铛+红点） */
const IcoBellSolid = (): React.JSX.Element => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
    <path
      fill="currentColor"
      d="M12 3a6 6 0 0 0-6 6v2.8l-1.5 2.6a1 1 0 0 0 .87 1.5h13.26a1 1 0 0 0 .87-1.5L18 11.8V9a6 6 0 0 0-6-6z"
    />
    <path fill="currentColor" d="M9.8 17.6a2.3 2.3 0 0 0 4.4 0z" />
  </svg>
)

/** Wi-Fi（收起态 US-005）：三段弧线信号图标 */
const IcoWifi = (): React.JSX.Element => (
  <IconSvg>
    <path d="M2.5 9.5a14 14 0 0 1 19 0" />
    <path d="M5.5 13a9.5 9.5 0 0 1 13 0" />
    <path d="M8.5 16.5a5 5 0 0 1 7 0" />
    <circle cx="12" cy="19.5" r="1" fill="currentColor" stroke="none" />
  </IconSvg>
)

/**
 * 无网络（用户 2026-11-19 参考图；同日「图标做的太丑了，你参考一下本机的」「完全对不上」）：
 * 不再手绘——直接用 Windows 自己画任务栏图标用的那个字形 U+F384
 * （Segoe Fluent Icons「地球 + 禁止符」，本机字体里按像素比对确认，相似度 0.78，远超其它候选）。
 * 与网线 U+E839 同一做法：字形由系统字体提供，观感与任务栏完全一致。
 * 字形本身铺满 em 框，所以字号单独收到 15px，视觉尺寸与旁边 18px 视框的 Wi-Fi 弧线相当。
 */
const IcoNoNet = (): React.JSX.Element => (
  <span className="fluent-ico nonet-glyph" aria-hidden="true">&#xF384;</span>
)

/**
 * 网线（收起态 US-005 插网线时）：直接用 Windows 系统图标字体里的以太网字形（U+E839）。
 *
 * 2026-11-18 用户「原图标太丑了，换成系统自带的」：原来手绘的 RJ45 插口在 18px 下
 * 糊成一团，看不出是网线。系统字形本身就是「显示器 + 网线插头」，与 Windows 设置页的
 * 以太网图标一致；Win10 的 Segoe MDL2 Assets 也带同一码位，字体链里做了回落。
 */
const IcoEthernet = (): React.JSX.Element => (
  <span className="fluent-ico" aria-hidden="true">&#xE839;</span>
)

/** 日历（日程页） */
const IcoCal = (): React.JSX.Element => (
  <IconSvg>
    <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
    <path d="M3.5 9.5h17M8 3v4M16 3v4" />
  </IconSvg>
)

/** 音符（音乐页）：实心音符更适合做控制条前缀 */
const IcoMusic = (): React.JSX.Element => (
  <IconSvg>
    <path d="M9 18V6.5l9-2v11" />
    <circle cx="6.5" cy="18" r="2.5" />
    <circle cx="15.5" cy="15.5" r="2.5" />
  </IconSvg>
)

/** 便签（随手记页，SPEC-quick-notes）：一张折角纸 + 两行字 */
const IcoNote = (): React.JSX.Element => (
  <IconSvg>
    <path d="M5 4.5h11l3 3v12H5z" />
    <path d="M16 4.5v3h3" />
    <path d="M8 12h8M8 15.5h5" />
  </IconSvg>
)

/** 图钉（随手记置顶，SPEC-quick-notes-polish） */
const IcoPin = (): React.JSX.Element => (
  <IconSvg>
    <path d="M9 3.5h6l-1 5 3 3v1.5H7V11.5l3-3z" />
    <path d="M12 13.5v7" />
  </IconSvg>
)

/** 铅笔（随手记编辑） */
const IcoPencil = (): React.JSX.Element => (
  <IconSvg>
    <path d="M4.5 19.5l4-1 9.5-9.5-3-3L5.5 15.5z" />
    <path d="M14 6l3 3" />
  </IconSvg>
)

/** 上一首 / 下一首 / 播放 / 暂停（音乐页控制按钮） */
const IcoPrev = (): React.JSX.Element => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor">
    <rect x="5" y="6" width="2.2" height="12" rx="1" />
    <path d="M19 6.6v10.8a.8.8 0 0 1-1.24.67l-8.1-5.4a.8.8 0 0 1 0-1.34l8.1-5.4A.8.8 0 0 1 19 6.6z" />
  </svg>
)

const IcoNext = (): React.JSX.Element => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor">
    <rect x="16.8" y="6" width="2.2" height="12" rx="1" />
    <path d="M5 6.6v10.8a.8.8 0 0 0 1.24.67l8.1-5.4a.8.8 0 0 0 0-1.34l-8.1-5.4A.8.8 0 0 0 5 6.6z" />
  </svg>
)

const IcoPlay = (): React.JSX.Element => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor">
    <path d="M8 5.6v12.8a.9.9 0 0 0 1.38.76l9.6-6.4a.9.9 0 0 0 0-1.52l-9.6-6.4A.9.9 0 0 0 8 5.6z" />
  </svg>
)

const IcoPause = (): React.JSX.Element => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor">
    <rect x="7" y="5" width="3.6" height="14" rx="1.2" />
    <rect x="13.4" y="5" width="3.6" height="14" rx="1.2" />
  </svg>
)

/** 小喇叭（音量行图标） */
const IcoVolume = (): React.JSX.Element => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" stroke="none" />
    <path d="M16.5 8.5a5 5 0 0 1 0 7" />
    <path d="M19 6a8.5 8.5 0 0 1 0 12" />
  </svg>
)

/** 文件夹（在文件夹中显示） */
const IcoFolder = (): React.JSX.Element => (
  <IconSvg>
    <path d="M3.5 6.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
  </IconSvg>
)

/** 列表视图（三行点线） */
const IcoList = (): React.JSX.Element => (
  <IconSvg>
    <path d="M9 6.5h11M9 12h11M9 17.5h11" />
    <circle cx="4.8" cy="6.5" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="4.8" cy="12" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="4.8" cy="17.5" r="1.1" fill="currentColor" stroke="none" />
  </IconSvg>
)

/** 大图标视图（四宫格） */
const IcoGrid = (): React.JSX.Element => (
  <IconSvg>
    <rect x="4" y="4" width="7" height="7" rx="1.6" />
    <rect x="13" y="4" width="7" height="7" rx="1.6" />
    <rect x="4" y="13" width="7" height="7" rx="1.6" />
    <rect x="13" y="13" width="7" height="7" rx="1.6" />
  </IconSvg>
)

/** 时钟（日程时间选择按钮，点它弹原生时间选择器） */
const IcoClock = (): React.JSX.Element => (
  <IconSvg>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </IconSvg>
)

/**
 * 岛仔（桌宠）已搬到 `./pet/`（SPEC-deskpet-skin）：
 * 形象画法按「皮肤」拆分，`App.tsx` 只负责决定尺寸、情绪和用哪套皮肤。
 * 原来这里的内联 `<Pet>` 原样搬进了 `pet/skinCapsule.tsx`，岛上长相不变。
 */


/** 待办面板：今天要做什么（今天的日程 + 待办混排） + 勾选 + 增 + 删 + 改（双击编辑） + 完成度 n/m
 *  US-033：待办页与「今天」同步——只列今天的日程，明天/昨天不出现，新增的内容存为今天的日程 */
function TodoPanel({
  onDonePulse,
  onStats,
  refreshTick,
}: {
  onDonePulse: () => void
  onStats: (done: number, total: number) => void
  /** 外部要求重拉列表（SPEC-data-import：导入完成后刷新）。变化即重拉 */
  refreshTick: number
}): React.JSX.Element {
  const [todos, setTodos] = useState<Todo[]>([])
  const [items, setItems] = useState<ScheduleItem[]>([])
  const [draft, setDraft] = useState('')
  // 双击编辑：正在改名的条目 id + 草稿
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const draftInputRef = useRef<HTMLInputElement | null>(null)
  // 列表超长时岛内滚动，新加的条目在可视区外 → 加完滚到底让用户看见（US-037）
  const todoListRef = useRef<HTMLUListElement | null>(null)
  // 新增时可选的时间（HH:mm 或空），复用日程页那套自绘深色时间面板
  const [time, setTime] = useState('')
  const [timePop, setTimePop] = useState(false)
  const timePopRef = useRef<HTMLDivElement>(null)
  // 新增时可选日期（2026-11-24 用户：给待办加一个选天添加的入口）。
  // 默认今天；日历页只管看，不再提供添加。
  const [addDay, setAddDay] = useState<string>(() => localDayKey())
  const [dayPop, setDayPop] = useState(false)
  const dayPopRef = useRef<HTMLDivElement>(null)
  // 添加时可选重复规则与结束日期（SPEC-repeat-schedule）；结束日期默认不限
  const [repeat, setRepeat] = useState<ScheduleRepeat>('none')
  const [repeatUntil, setRepeatUntil] = useState<string | null>(null)
  const [repeatPop, setRepeatPop] = useState(false)
  const [repeatUntilOpen, setRepeatUntilOpen] = useState(false)
  const repeatPopRef = useRef<HTMLDivElement>(null)
  // 清除已完成：两段式确认（SPEC-clear-completed-todos）。第一次点只变文案，再点才清
  const [confirmClearDone, setConfirmClearDone] = useState(false)

  useEffect(() => {
    let alive = true
    void window.island.todosList().then((list) => {
      if (alive) setTodos(list)
    })
    void window.island.scheduleList().then((list) => {
      if (alive) setItems(list)
    })
    return () => {
      alive = false
    }
    // refreshTick 变化时重拉（导入数据后）；挂载时也拉一次
  }, [refreshTick])

  // 时间面板开着时，点面板外自动收起
  useEffect(() => {
    if (!timePop) return
    const onDown = (e: MouseEvent): void => {
      if (!timePopRef.current?.contains(e.target as Node)) setTimePop(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [timePop])
  // 滚轮一次一格，保证每个小时/分钟都停得下来（SPEC-time-picker-wheel）
  useTimePopWheel(timePopRef, timePop)

  // 选日期浮层：点外面或按 Esc 收起
  useEffect(() => {
    if (!dayPop) return
    const onDown = (e: MouseEvent): void => {
      if (!dayPopRef.current?.contains(e.target as Node)) {
        const btn = (e.target as Element).closest?.('.todo-day-btn')
        if (!btn) setDayPop(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setDayPop(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [dayPop])

  // 重复浮层：点外面或按 Esc 收起
  useEffect(() => {
    if (!repeatPop) return
    const onDown = (e: MouseEvent): void => {
      if (!repeatPopRef.current?.contains(e.target as Node)) {
        const btn = (e.target as Element).closest?.('.todo-repeat-btn')
        if (!btn) setRepeatPop(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setRepeatPop(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [repeatPop])

  // 只取今天（本地日期）的日程：明天的、昨天的一律不进来
  const today = localDayKey()
  const todayItems = items.filter((it) => it.day === today)
  const schedSorted = [...todayItems].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1
    if (a.time && b.time) return a.time.localeCompare(b.time)
    if (a.time) return -1
    if (b.time) return 1
    return a.createdAt - b.createdAt
  })
  const todoSorted = [...todos].sort((a, b) => Number(a.done) - Number(b.done))
  // 滚轮一次一行（SPEC-preview-feedback-1），待办与今天的日程混排后行数变化时重挂
  useStepWheel(todoListRef, 'y', `${schedSorted.length}-${todoSorted.length}`)
  // 「清除已完成」统计本页所有已完成项：独立待办 + 今天的日程（2026-11-30 用户定）
  const doneTodoCount = todos.filter((t) => t.done).length
  // 重复日程不参与「清除已完成」（明天还要用），计数也排除（SPEC-repeat-schedule）
  const doneSchedCount = todayItems.filter((it) => it.done && it.repeat === 'none').length
  const clearDoneCount = doneTodoCount + doneSchedCount

  // 完成度统计上抛给面板头（右上角「n/m 已完成」）：待办 + 今天的日程一起算
  const done = todos.filter((t) => t.done).length + todayItems.filter((it) => it.done).length
  const total = todos.length + todayItems.length
  useEffect(() => {
    onStats(done, total)
  }, [done, total, onStats])

  const hm = formatClock(new Date())
  // 日期按钮的文案 / 选日期浮层里的小蓝点（有安排的日期）
  const addDayLabel = addDay === today ? '今天' : `${Number(addDay.slice(5, 7))}月${Number(addDay.slice(8, 10))}日`
  const addDayMarked = useMemo(() => new Set(items.map((it) => it.day)), [items])

  const add = useCallback(async () => {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    const t = time
    const day = addDay
    setTime('')
    setTimePop(false)
    // 存为所选日期的日程（默认今天）：今天在待办页与日程页都能看到，
    // 选明天就只进日历，待办页列表仍只列今天（2026-11-24 用户要求）
    setItems(
      await window.island.scheduleAdd(text, t || null, day, repeat, repeat === 'none' ? null : repeatUntil)
    )
    // 加完保持输入框焦点，方便连着录几条
    draftInputRef.current?.focus()
    // 新条目在列表尾部，列表超长时会滚出可视区——滚到底让用户看见它加上了（US-037）
    requestAnimationFrame(() => todoListRef.current?.scrollTo({ top: todoListRef.current.scrollHeight }))
  }, [draft, time, addDay, repeat, repeatUntil])

  const toggle = useCallback(
    async (t: Todo) => {
      setTodos(await window.island.todosToggle(t.id))
      // 从未完成勾成已完成 → 通知岛仔开心
      if (!t.done) onDonePulse()
    },
    [onDonePulse]
  )

  const toggleSched = useCallback(
    async (it: ScheduleItem) => {
      setItems(await window.island.scheduleToggle(it.id))
      if (!it.done) onDonePulse()
    },
    [onDonePulse]
  )

  const remove = useCallback(async (id: string) => {
    setTodos(await window.island.todosRemove(id))
  }, [])

  // 确认态再点一次才真正清除：已完成待办 + 今天已完成的日程（SPEC-clear-completed-todos）
  const clearDone = useCallback(async () => {
    setConfirmClearDone(false)
    const day = localDayKey()
    const [nextTodos, nextItems] = await Promise.all([
      window.island.todosClearDone(),
      window.island.scheduleClearDoneDay(day)
    ])
    setTodos(nextTodos)
    setItems(nextItems)
  }, [])

  const removeSched = useCallback(async (id: string) => {
    setItems(await window.island.scheduleRemove(id))
  }, [])

  // 日程条目双击改名（与日程页同款交互，复用 schedule:edit）
  const [editingSchedId, setEditingSchedId] = useState<string | null>(null)
  const [schedEditDraft, setSchedEditDraft] = useState('')
  const startSchedEdit = useCallback((it: ScheduleItem) => {
    setEditingSchedId(it.id)
    setSchedEditDraft(it.text)
  }, [])
  const commitSchedEdit = useCallback(async () => {
    const id = editingSchedId
    const t = schedEditDraft.trim()
    setEditingSchedId(null)
    if (!id || !t) return // 空文本视为取消，不误清内容
    setItems(await window.island.scheduleEdit(id, { text: t }))
  }, [editingSchedId, schedEditDraft])

  // 双击进入编辑：草稿先填当前文本，下次渲染时选中全部
  const startEdit = useCallback((t: Todo) => {
    setEditingId(t.id)
    setEditDraft(t.text)
  }, [])

  const commitEdit = useCallback(async () => {
    const id = editingId
    const text = editDraft.trim()
    setEditingId(null)
    if (!id) return
    if (!text) return // 空文本视为取消，不误删内容
    setTodos(await window.island.todosRename(id, text))
  }, [editingId, editDraft])

  return (
    <div className="todo-panel">
      <div className="todo-add">
        <input
          ref={draftInputRef}
          className="todo-input"
          value={draft}
          placeholder={
            addDay === today ? '加一条今天要做的事，回车连记…' : `加到 ${addDayLabel}，回车连记…`
          }
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // 拦住冒泡：岛根 onKeyDown 见到 Enter/空格会 toggle() 收起岛（US-036 踩坑）。
            // 拼音输入用空格选字、回车上屏都会冒泡到这里，把正在输入的岛收走。
            e.stopPropagation()
            if (e.key === 'Enter') void add()
          }}
        />
        {/* 日期按钮：选这条任务加到哪一天（默认今天）。日历页只负责看，添加入口在这里。 */}
        <div className="todo-day-wrap">
          <button
            type="button"
            className={`todo-day-btn ${addDay !== today ? 'picked' : ''} ${dayPop ? 'open' : ''}`}
            title={addDay === today ? '加到今天，点击换一天' : `将加到 ${addDayLabel}，点击换一天`}
            aria-label={`选择日期：${addDayLabel}`}
            aria-expanded={dayPop}
            onClick={() => {
              setDayPop((v) => !v)
              setRepeatPop(false)
              setRepeatUntilOpen(false)
            }}
          >
            {addDayLabel}
          </button>
          {dayPop && (
            <div className="todo-day-pop" ref={dayPopRef}>
              <MonthCalendar
                selected={addDay}
                markedDays={addDayMarked}
                onSelect={(d) => {
                  setAddDay(d)
                  setDayPop(false)
                  // 换了开始日期后，结束日期不能早于它
                  if (repeatUntil !== null && repeatUntil < d) setRepeatUntil(null)
                }}
              />
            </div>
          )}
        </div>
        {/* 重复按钮：不重复 / 每天 / 每周 X / 每月 N 日，可选结束日期（SPEC-repeat-schedule） */}
        <div className="todo-repeat-wrap">
          <button
            type="button"
            className={`todo-day-btn todo-repeat-btn ${repeat !== 'none' ? 'picked' : ''} ${repeatPop ? 'open' : ''}`}
            title={
              repeat === 'none'
                ? '设置重复'
                : `重复：${repeatLabel(repeat, addDay)}${repeatUntil ? `，到 ${repeatUntil}` : ''}`
            }
            aria-label={repeat === 'none' ? '设置重复' : `重复：${repeatLabel(repeat, addDay)}`}
            aria-expanded={repeatPop}
            onClick={() => {
              setRepeatPop((v) => !v)
              setDayPop(false)
              setRepeatUntilOpen(false)
            }}
          >
            {repeat === 'none' ? '重复' : repeatLabel(repeat, addDay)}
          </button>
          {repeatPop && (
            <div className="todo-repeat-pop" ref={repeatPopRef}>
              {repeatUntilOpen ? (
                <>
                  <div className="repeat-pop-head">
                    <span>结束日期</span>
                    <button
                      type="button"
                      className="repeat-pop-clear"
                      onClick={() => {
                        setRepeatUntil(null)
                        setRepeatUntilOpen(false)
                      }}
                    >
                      不限
                    </button>
                    <button
                      type="button"
                      className="repeat-pop-clear"
                      onClick={() => setRepeatUntilOpen(false)}
                    >
                      返回
                    </button>
                  </div>
                  <MonthCalendar
                    selected={repeatUntil ?? addDay}
                    markedDays={NO_MARKED_DAYS}
                    onSelect={(d) => {
                      setRepeatUntil(d)
                      setRepeatUntilOpen(false)
                    }}
                  />
                </>
              ) : (
                <>
                  <div className="repeat-pop-head">
                    <span>重复</span>
                  </div>
                  <div className="repeat-pop-grid">
                    {repeatOptions(addDay).map((o) => (
                      <button
                        key={o.value}
                        type="button"
                        data-repeat-opt={o.value}
                        className={`repeat-opt ${repeat === o.value ? 'on' : ''}`}
                        aria-pressed={repeat === o.value}
                        onClick={() => {
                          setRepeat(o.value)
                          if (o.value === 'none') {
                            setRepeatUntil(null)
                            setRepeatUntilOpen(false)
                          }
                        }}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                  {repeat !== 'none' && (
                    <button
                      type="button"
                      className="repeat-pop-until"
                      data-repeat-until
                      title="最后一次重复的日期（含当天）；不限则一直重复"
                      onClick={() => setRepeatUntilOpen(true)}
                    >
                      <span>结束日期</span>
                      <span className="repeat-until-value">
                        {repeatUntil
                          ? `${Number(repeatUntil.slice(5, 7))}月${Number(repeatUntil.slice(8, 10))}日`
                          : '不限'}
                      </span>
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        {/* 时钟按钮：可选时间，选过之后高亮显示，再点可收起 */}
        <button
          type="button"
          className={`sched-time-btn ${time ? 'picked' : ''} ${timePop ? 'open' : ''}`}
          title={time ? `已选 ${time}，点击重选` : '可选：加个时间'}
          aria-label={time ? `已选时间 ${time}，点击重选` : '选择时间'}
          aria-expanded={timePop}
          onClick={() => setTimePop((v) => !v)}
        >
          <IcoClock />
        </button>
        <button
          type="button"
          className="todo-add-btn"
          title="添加"
          aria-label="添加"
          onClick={() => void add()}
        >
          +
        </button>
        {timePop && (
          <div className="sched-time-pop" ref={timePopRef}>
            <div className="time-pop-head">
              <span>{time ? `已选 ${time}` : '选择时间'}</span>
              {time && (
                <button
                  type="button"
                  className="time-pop-clear"
                  onClick={() => {
                    setTime('')
                  }}
                >
                  清除
                </button>
              )}
            </div>
            <div className="time-pop-cols">
              <div className="time-pop-col">
                {Array.from({ length: 24 }, (_, h) => (
                  <button
                    key={h}
                    type="button"
                    className={`time-pop-cell ${time.slice(0, 2) === String(h).padStart(2, '0') ? 'picked' : ''}`}
                    onClick={() => setTime((prev) => `${String(h).padStart(2, '0')}${prev.slice(2) || ':00'}`)}
                  >
                    {String(h).padStart(2, '0')}
                  </button>
                ))}
              </div>
              <div className="time-pop-col">
                {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`time-pop-cell ${time.slice(3) === String(m).padStart(2, '0') ? 'picked' : ''}`}
                    onClick={() => setTime((prev) => `${prev.slice(0, 2) || '08'}:${String(m).padStart(2, '0')}`)}
                  >
                    {String(m).padStart(2, '0')}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
      {/* 选了非今天的日期时，列表仍只列今天，明确告诉用户新任务加到哪、去哪看 */}
      {addDay !== today && (
        <div className="todo-day-hint">
          将任务加到 <b>{addDayLabel}</b> · 在「日程」日历里查看
        </div>
      )}
      <ul className="todo-list" ref={todoListRef}>
        {schedSorted.length === 0 && todoSorted.length === 0 && (
          <li className="todo-empty">今天还没有安排，加一条吧</li>
        )}
        {/* 今天的日程：只显示时间（不显示日期），过点未完成的徽标变橙 */}
        {schedSorted.map((it) => (
          <li key={`s${it.id}`} className={`todo-item todo-sched ${it.done ? 'done' : ''}`}>
            <button
              type="button"
              className={`todo-check ${it.done ? 'checked' : ''}`}
              title={it.done ? '标记为未完成' : '标记为已完成'}
              aria-label={it.done ? `标记日程 ${it.text} 为未完成` : `标记日程 ${it.text} 为已完成`}
              onClick={() => void toggleSched(it)}
            >
              {it.done ? <IcoCheck /> : ''}
            </button>
            {it.time && (
              <span className={`sched-badge ${!it.done && it.time <= hm ? 'sched-past' : ''}`}>{it.time}</span>
            )}
            {it.repeat !== 'none' && <span className="sched-repeat">{repeatLabel(it.repeat, it.day)}</span>}
            {editingSchedId === it.id ? (
              <input
                className="todo-edit"
                autoFocus
                value={schedEditDraft}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setSchedEditDraft(e.target.value)}
                onBlur={() => void commitSchedEdit()}
                onKeyDown={(e) => {
                  // 拦住冒泡：岛根 onKeyDown 见到 Enter/空格会 toggle() 收起岛（US-036 踩坑）
                  e.stopPropagation()
                  if (e.key === 'Enter') void commitSchedEdit()
                  if (e.key === 'Escape') {
                    e.stopPropagation() // Esc 另有「收起岛」的全局监听，编辑框内 Esc 只取消编辑
                    setEditingSchedId(null)
                  }
                }}
              />
            ) : (
              <span
                className="todo-text"
                title="双击编辑"
                onDoubleClick={() => startSchedEdit(it)}
              >
                {it.text}
              </span>
            )}
            <button
              type="button"
              className="todo-del"
              title="删除"
              aria-label={`删除日程 ${it.text}`}
              onClick={() => void removeSched(it.id)}
            >
              ×
            </button>
          </li>
        ))}
        {todoSorted.map((t) => (
          <li key={t.id} className={`todo-item ${t.done ? 'done' : ''}`}>
            <button
              type="button"
              className={`todo-check ${t.done ? 'checked' : ''}`}
              title={t.done ? '标记为未完成' : '标记为已完成'}
              aria-label={t.done ? `标记 ${t.text} 为未完成` : `标记 ${t.text} 为已完成`}
              onClick={() => void toggle(t)}
            >
              {t.done ? <IcoCheck /> : ''}
            </button>
            {editingId === t.id ? (
              <input
                className="todo-edit"
                autoFocus
                value={editDraft}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setEditDraft(e.target.value)}
                onBlur={() => void commitEdit()}
                onKeyDown={(e) => {
                  // 拦住冒泡：岛根 onKeyDown 见到 Enter/空格会 toggle() 收起岛，
                  // 编辑框里回车提交会把整座岛收走（US-036 实测踩坑，待办编辑框同修）
                  e.stopPropagation()
                  if (e.key === 'Enter') void commitEdit()
                  if (e.key === 'Escape') {
                    e.stopPropagation() // Esc 另有「收起岛」的全局监听，编辑框内 Esc 只取消编辑
                    setEditingId(null)
                  }
                }}
              />
            ) : (
              <span
                className="todo-text"
                title="双击编辑"
                onDoubleClick={() => startEdit(t)}
              >
                {t.text}
              </span>
            )}
            <button
              type="button"
              className="todo-del"
              title="删除"
              aria-label={`删除待办 ${t.text}`}
              onClick={() => void remove(t.id)}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      {/* 清除已完成（SPEC-clear-completed-todos）：破坏性操作两段式确认。
          统计本页所有已完成项（待办 + 今天的日程）；没有已完成项时不出现。 */}
      {clearDoneCount > 0 && (
        <div className="todo-clear-row">
          <button
            type="button"
            className={`todo-clear-done ${confirmClearDone ? 'confirm' : ''}`}
            title={
              confirmClearDone
                ? '再点一次确认清除'
                : `清除 ${clearDoneCount} 条已完成（待办 ${doneTodoCount}、日程 ${doneSchedCount}）`
            }
            aria-label={
              confirmClearDone ? '确认清除已完成的条目' : `清除已完成条目，共 ${clearDoneCount} 条`
            }
            aria-expanded={confirmClearDone}
            onBlur={() => setConfirmClearDone(false)}
            onClick={() => {
              if (confirmClearDone) void clearDone()
              else setConfirmClearDone(true)
            }}
          >
            {confirmClearDone ? '确认清除？' : `清除已完成 ${clearDoneCount} 条`}
          </button>
        </div>
      )}
      {/* 美化-04：完成度进度条（细轨 + 圆头填充 + 百分比）。
          放在列表下方而不是头部——头部已经有圆环在显示同一个数，列表下方这一条
          是"扫一眼就知道还剩多少"的横向读数，和头部圆环互为补充。 */}
      {total > 0 && (
        <div className="todo-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
          <div className="todo-progress-bar">
            <div
              className={`todo-progress-fill ${done >= total ? 'full' : ''}`}
              style={{ transform: `scaleX(${total > 0 ? done / total : 0})` }}
            />
          </div>
          <span className="todo-progress-text">
            {done >= total ? '今天全部做完' : `还差 ${total - done} 件`}
            <b>{Math.round((done / total) * 100)}%</b>
          </span>
        </div>
      )}
    </div>
  )
}

/** 按扩展名给文件图标配色 */
function extColor(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  // 2026-11-24 换皮：原值是 Material Design 2014 那套高饱和色（#4fc3f7/#ff8a65/#ba68c8…），
  // 在深色面板上很跳。保留「按类型分色」的功能性，但降饱和，同一亮度档，看起来是一套而不是拼盘。
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) return '#7fb3e0'
  if (['mp4', 'mkv', 'avi', 'mov'].includes(ext)) return '#e09a80'
  if (['mp3', 'wav', 'flac', 'm4a'].includes(ext)) return '#a98cc8'
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return '#dcb277'
  if (['doc', 'docx', 'pdf', 'txt', 'md'].includes(ext)) return '#84b894'
  if (['xls', 'xlsx', 'csv'].includes(ext)) return '#a9bd84'
  if (['exe', 'msi', 'lnk'].includes(ext)) return '#9aa7b0'
  return '#a8b2b9'
}

/** 通用文件图标：优先用系统真实图标（真实文件按路径缓存，失效条目按扩展名），拿不到退回折角纸片 */
function FileIcon({ name, path }: { name: string; path: string }): React.JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void window.island.shelfIcon(name, path).then((p) => {
      if (alive) setSrc(p)
    })
    return () => {
      alive = false
    }
  }, [name, path])
  if (src) {
    // 走 ldapp:// 自定义协议，理由见 iconUrl() 的注释（开发版 http 源引用 file:// 会被拦）
    const url = `ldapp://local/${encodeURIComponent(src)}`
    return <img className="shelf-icon" src={url} alt="" draggable={false} />
  }
  const color = extColor(name)
  return (
    <svg className="shelf-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M6 2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"
        fill={color}
        opacity="0.9"
      />
      <path d="M15 2l5 5h-5z" fill="#ffffff" opacity="0.45" />
    </svg>
  )
}

/** 置物架面板：拖文件进来暂存，点击打开，可删除/清空 */
function ShelfPanel({
  onDragStateChange
}: {
  /** 告诉岛根「现在是在拖置物架里的条目」，别把它当成拖文件进岛（2026-11-27） */
  onDragStateChange?: (dragging: boolean) => void
}): React.JSX.Element {
  const [items, setItems] = useState<ShelfItem[]>([])
  const [dragOver, setDragOver] = useState(false)
  /**
   * 底部提示条。kind=missing 时说明文件已不在，并带「从架子上移除」按钮；
   * kind=failed 是系统打开失败（极少见），只显示中文说明 + 原始报错。
   */
  const [notice, setNotice] = useState<{ kind: 'missing' | 'failed'; text: string; removeId?: string } | null>(
    null
  )
  // 视图只有两种（用户 2026-11-24：「就保留大图标和列表，点切换键来切换」）：
  // 大图标（横向一排滚动，两侧箭头）或列表（纵向滚动）
  // 初值默认「大图标」，mount 后从 prefs.json 异步回填（US-037）——与页面裁剪同为
  // 「先默认后异步回填」的既有模式；localStorage 版跨重启会丢已废弃。
  const [view, setView] = useState<ShelfView>('lg')
  // 视图记忆回填：只在挂载时读一次 prefs.json，合法值才应用（用户已点的操作不覆盖——
  // 回填窗口极短（几十毫秒），实际冲突概率可忽略）
  const viewDirty = useRef(false)
  useEffect(() => {
    let alive = true
    window.island
      .prefsGet()
      .then((prefs) => {
        if (!alive || viewDirty.current) return
        const v = prefs.shelfView
        if (v === 'lg' || v === 'list') setView(v)
      })
      .catch(() => {
        /* 读不到就用默认 */
      })
    return () => {
      alive = false
    }
  }, [])
  // 清空按钮二次确认态：第一次点变「确认清空？」，再点才真正清
  const [confirmClear, setConfirmClear] = useState(false)
  // 批量移除（SPEC-shelf-batch）：选择模式 + 已选 id + 「移除所选」二次确认
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [confirmRemoveSelected, setConfirmRemoveSelected] = useState(false)
  // 图标视图横向滚动：是否还有更多内容（决定两侧箭头显隐）
  const [canScroll, setCanScroll] = useState(false)
  /**
   * 正在被拖的条目（null = 没有架内拖动）。
   * 2026-11-27 起拖动改走**系统级拖拽**（`webContents.startDrag`），因为 HTML5 拖拽
   * 拖不出岛、拖到剪映/资源管理器对端收不到文件。这个 ref 只用来区分
   * 「架内拖动（可以落到别的格子上换位）」和「外部文件拖入（要冒泡到岛根加进架子）」。
   */
  const reorderFrom = useRef<ShelfItem | null>(null)
  const reorderSeq = useRef(0)
  /** 系统拖拽没有 dragend（dragstart 里 preventDefault 了），用这个定时器兜底清掉拖动标记 */
  const dragResetTimer = useRef(0)
  /** 图标视图滚动容器 */
  const scrollRef = useRef<HTMLDivElement>(null)
  /** 列表视图滚动容器（滚轮一次一行，SPEC-preview-feedback-1） */
  const shelfListRef = useRef<HTMLUListElement | null>(null)
  const updateCanScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) {
      setCanScroll(false)
      return
    }
    setCanScroll(el.scrollWidth > el.clientWidth + 4)
  }, [])

  // 内容/视图变化后量一次能否滚动；rAF 等布局落定（首次挂载时 strip 可能还没排好版）
  useEffect(() => {
    const id = window.requestAnimationFrame(updateCanScroll)
    return () => window.cancelAnimationFrame(id)
  }, [items, view, updateCanScroll])

  // 容器尺寸变化（窗口展开/收起、换页动画）也要重量
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(updateCanScroll)
    ro.observe(el)
    return () => ro.disconnect()
  }, [view, updateCanScroll])

  // 横条滚轮：竖向滚轮转成横向滚，一次一个图标（SPEC-preview-feedback-1）。
  // 原生 delta≈100 会一次跳过好几个格子；这里按「格子宽 + 间距」走，
  // 到两端绕回另一头（用户 2026-11-16「左右两边的滚动循环」）。
  useStepWheel(scrollRef, 'x', `${view}-${items.length}`, { wrap: true, itemSelector: '.shelf-cell' })
  // 列表视图：滚轮一次一行
  useStepWheel(shelfListRef, 'y', `${view}-${items.length}`)

  /**
   * 两侧箭头：一次一个图标；到头再点一次就绕到另一头（循环，用户 2026-11-16 要求）。
   * 2026-11-30 用户反馈「一直点右切，会有一次点了没有切下一个」：原实现用平滑滚动，
   * 且最后一格只差十几像素到顶（补右侧内边距），那一下看起来像没切。改为瞬时滚动；
   * 若按一格走完离顶不足半格，就本下直接滚到顶，下一次点击再循环。
   */
  const scrollBy = (dir: number): void => {
    const el = scrollRef.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    if (max <= 1) return
    const cell = el.querySelector('.shelf-cell') as HTMLElement | null
    const box = cell?.parentElement
    const gap = box ? parseFloat(getComputedStyle(box).columnGap || '0') || 0 : 0
    const step = Math.round((cell?.offsetWidth ?? 84) + gap)
    const base = el.scrollLeft
    let target: number
    if (dir > 0) {
      if (base >= max - 1) {
        target = 0
      } else {
        target = Math.min(base + step, max)
        if (target < max - 1 && max - target < step / 2) target = max
      }
    } else if (base <= 1) {
      target = max
    } else {
      target = Math.max(base - step, 0)
      if (target > 1 && target < step / 2) target = 0
    }
    el.scrollTo({ left: target, behavior: 'auto' })
  }

  useEffect(() => {
    let alive = true
    void window.island.shelfList().then((l) => {
      if (alive) setItems(l)
    })
    return () => {
      alive = false
    }
  }, [])

  // 拖放落点在整岛根上，本面板不直接收 drop；这里只订阅广播的落盘通知
  useEffect(() => {
    window.island.onShelfAdded((list) => {
      setItems(list)
      setDragOver(false)
      setNotice(null)
    })
    // 系统拖拽结束（拖到岛外松手 / 拖到别的应用）：复位架内拖动标记。
    // 没有这个信号，标记会一直挂着，下次拖外部文件进来会被格子误吞。
    window.island.onShelfDragEnded(() => {
      reorderFrom.current = null
      onDragStateChange?.(false)
      window.clearTimeout(dragResetTimer.current)
    })
  }, [onDragStateChange])

  const remove = useCallback(async (id: string) => {
    setItems(await window.island.shelfRemove(id))
    setNotice(null)
  }, [])

  const clear = useCallback(async () => {
    setItems(await window.island.shelfClear())
    setNotice(null)
  }, [])

  const exitSelectMode = useCallback(() => {
    setSelectMode(false)
    setSelected(new Set())
    setConfirmRemoveSelected(false)
  }, [])

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setConfirmRemoveSelected(false)
  }, [])

  /** 批量移除：第一次点进入确认态，再点才真正移出（破坏性操作二次确认） */
  const removeSelected = useCallback(async () => {
    if (!confirmRemoveSelected) {
      setConfirmRemoveSelected(true)
      return
    }
    const ids = [...selected]
    if (ids.length === 0) return
    setItems(await window.island.shelfRemoveMany(ids))
    setNotice(null)
    exitSelectMode()
  }, [confirmRemoveSelected, selected, exitSelectMode])

  // 架子内容在别处变了（拖入新文件 / 清空 / 单条删除）时，把已勾选但已不存在的 id 剔掉，
  // 避免「已选 N 个」里混着已经不在架上的条目
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const alive = new Set(items.map((x) => x.id))
      const next = new Set<string>()
      for (const id of prev) if (alive.has(id)) next.add(id)
      return next.size === prev.size ? prev : next
    })
  }, [items])

  // 架子上一条都不剩时自动退出选择模式（否则工具栏会停在空的选择界面）
  useEffect(() => {
    if (selectMode && items.length === 0) exitSelectMode()
  }, [selectMode, items.length, exitSelectMode])

  /**
   * 打开条目。文件已不在时不再显示英文系统报错，而是给一句中文说明 + 一键移除；
   * 真的打开失败（权限、关联程序缺失等）也翻成人话，英文原文放在括号里兜底。
   */
  const open = useCallback(async (it: ShelfItem) => {
    const r = await window.island.shelfOpen(it.path)
    if (r.ok) {
      setNotice(null)
      return
    }
    if (r.reason === 'missing') {
      setNotice({ kind: 'missing', text: `「${it.name}」已经不在了，可能被移走或删除。`, removeId: it.id })
      return
    }
    if (r.reason === 'empty') {
      setNotice({ kind: 'failed', text: '这个条目没有记录文件路径，无法打开。' })
      return
    }
    setNotice({
      kind: 'failed',
      text: `「${it.name}」打不开：系统没能用默认程序打开它。${r.detail ? `（${r.detail}）` : ''}`
    })
  }, [])

  /** 「在文件夹中显示」：失效条目直接说明原因，不再静默失败 */
  const reveal = useCallback(async (it: ShelfItem) => {
    const r = await window.island.shelfShowInFolder(it.path)
    if (r.ok) {
      setNotice(null)
      return
    }
    if (r.reason === 'missing') {
      setNotice({ kind: 'missing', text: `「${it.name}」已经不在了，找不到它的文件夹。`, removeId: it.id })
      return
    }
    setNotice({ kind: 'failed', text: `「${it.name}」没有可定位的路径。` })
  }, [])

  // 网格内拖动换位：拖起记 id，落到另一个格子上与目标**互换位置**（最直觉的桌面语义）。
  // 用函数式更新拿最新列表；主进程返回的排序列表是唯一真相，inFlight 序号防旧响应覆盖新顺序
  const reorderTo = useCallback(async (target: ShelfItem) => {
    const from = reorderFrom.current
    reorderFrom.current = null
    if (!from || from.id === target.id) return
    setItems((prev) => {
      const ids = prev.map((x) => x.id)
      const fi = ids.indexOf(from.id)
      const ti = ids.indexOf(target.id)
      if (fi === -1 || ti === -1) return prev
      // 互换：A 拖到 B 上，A 占 B 的位置，B 退到 A 原来的位置
      ;[ids[fi], ids[ti]] = [ids[ti], ids[fi]]
      // 换位序号：只有最新一次 reorder 的响应才允许覆盖 items，避免 IPC 慢响应乱序回写
      const seq = ++reorderSeq.current
      void window.island.shelfReorder(ids).then((sorted) => {
        if (seq === reorderSeq.current) setItems(sorted)
      })
      return prev.map((x) => (x.id === from.id ? { ...x } : x))
    })
  }, [])

  /**
   * 起拖：架内换位与拖出到别的应用**用同一次系统拖拽**完成（2026-11-27）。
   *
   * 为什么不是「两种拖拽」：探针实测 `webContents.startDrag` 一旦发起，
   * 拖回自己窗口时页面仍能收到 drop（`files=1`），所以同一次拖拽既能落到别的格子换位、
   * 也能落到外部应用被收下，不需要用户分两种手势。
   *
   * 三个必须照做的细节（`.tmp/dragtest` 实测，Electron 45.2.1）：
   * 1. `preventDefault()` 掐掉 HTML5 拖拽，否则 startDrag 不接管（跨进程只收到 text/plain、files=0）；
   * 2. 拖拽图标不能为空，主进程侧已兜底；
   * 3. startDrag 阻塞到拖拽结束，所以用 send 不 await，并起定时器兜底复位拖动标记。
   */
  const startShelfDrag = useCallback(
    (it: ShelfItem) => {
      if (it.missing) return
      reorderFrom.current = it
      onDragStateChange?.(true)
      window.island.shelfStartDrag(it.path)
      // 兜底：万一主进程的 shelf:drag-ended 没到（窗口被销毁等），30 秒后自己清掉
      window.clearTimeout(dragResetTimer.current)
      dragResetTimer.current = window.setTimeout(() => {
        reorderFrom.current = null
        onDragStateChange?.(false)
      }, 30000)
    },
    [onDragStateChange]
  )

  const fmtSize = (n: number): string => {
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
  }

  return (
    <div className="todo-panel">
      <div className="shelf-toolbar">
        <span className="shelf-count">
          {selectMode ? `已选 ${selected.size} 个` : `${items.length} 个文件`}
        </span>
        <span className="shelf-toolbar-spacer" />
        {selectMode ? (
          <>
            <button
              type="button"
              className={`shelf-tool-btn ${confirmRemoveSelected ? 'confirm' : ''}`}
              data-shelf-remove-selected
              aria-expanded={confirmRemoveSelected}
              disabled={selected.size === 0}
              onClick={() => void removeSelected()}
              onBlur={() => setConfirmRemoveSelected(false)}
            >
              {confirmRemoveSelected ? '确认移除？' : '移除所选'}
            </button>
            <button type="button" className="shelf-tool-btn" data-shelf-select-cancel onClick={exitSelectMode}>
              取消
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="shelf-tool-btn"
              data-shelf-select-start
              disabled={items.length === 0}
              onClick={() => {
                setSelected(new Set())
                setConfirmRemoveSelected(false)
                setSelectMode(true)
              }}
            >
              选择
            </button>
            {/* 视图切换：只有大图标/列表两种，点一下直接切到另一种（用户 2026-11-24 要求） */}
            <button
              type="button"
              className="shelf-view-btn"
              title={view === 'lg' ? '切换为列表' : '切换为大图标'}
              aria-label={view === 'lg' ? '切换为列表视图' : '切换为大图标视图'}
              onClick={() => {
                const next: ShelfView = view === 'lg' ? 'list' : 'lg'
                viewDirty.current = true
                setView(next)
                window.island.prefsSet({ shelfView: next }).catch(() => {
                  /* 写不进去就算了，不打扰用户 */
                })
              }}
            >
              {view === 'lg' ? <IcoGrid /> : <IcoList />}
            </button>
            <button
              type="button"
              className={`todo-del ${confirmClear ? 'confirm-clear' : ''}`}
              title="清空置物架"
              aria-label="清空置物架"
              // 破坏性操作二次确认（baseline-ui: MUST confirm destructive actions）：第一次点进入确认态，失焦取消
              aria-expanded={confirmClear}
              onClick={() => {
                if (confirmClear) {
                  void clear()
                  setConfirmClear(false)
                } else {
                  setConfirmClear(true)
                }
              }}
              onBlur={() => setConfirmClear(false)}
              disabled={items.length === 0}
            >
              {confirmClear ? '确认清空？' : '清空'}
            </button>
          </>
        )}
      </div>
      <div className={`shelf-drop ${view} ${dragOver ? 'over' : ''}`}>
        {items.length === 0 ? (
          <span className="shelf-drop-hint">把文件拖进来暂存（落在岛内任意位置）</span>
        ) : view === 'list' ? (
          <ul className="shelf-list" ref={shelfListRef}>
            {items.map((it) => (
              <li
                key={it.id}
                className={`shelf-item ${it.missing ? 'missing' : ''} ${selectMode ? 'selecting' : ''} ${
                  selectMode && selected.has(it.id) ? 'sel' : ''
                }`}
                title={it.missing ? `文件已不在：${it.path}` : it.path}
                draggable={!it.missing && !selectMode}
                onDragStart={(e) => {
                  // 选择模式下禁用拖动，避免和点选冲突（SPEC-shelf-batch）
                  if (selectMode) {
                    e.preventDefault()
                    return
                  }
                  // 拖出到别的应用（2026-11-27）：必须掐掉 HTML5 拖拽，让主进程的
                  // startDrag 接管系统级拖拽，否则拖到剪映/资源管理器对端收不到文件
                  e.preventDefault()
                  startShelfDrag(it)
                }}
              >
                {selectMode && (
                  <button
                    type="button"
                    className={`shelf-check ${selected.has(it.id) ? 'on' : ''}`}
                    data-shelf-check={it.id}
                    aria-pressed={selected.has(it.id)}
                    aria-label={`选择 ${it.name}`}
                    onClick={() => toggleSelect(it.id)}
                  >
                    {selected.has(it.id) ? <IcoCheck /> : ''}
                  </button>
                )}
                <FileIcon name={it.name} path={it.path} />
                <button
                  type="button"
                  className="shelf-name"
                  title={it.missing ? '文件已不在（点击查看）' : selectMode ? '点击选择' : '双击打开'}
                  onClick={() => {
                    if (selectMode) toggleSelect(it.id)
                    else if (it.missing) void open(it)
                  }}
                  onDoubleClick={() => {
                    if (!selectMode) void open(it)
                  }}
                >
                  {it.name}
                </button>
                {it.missing && (
                  <span className="shelf-badge-missing" aria-label="文件已不在">
                    失效
                  </span>
                )}
                <span className="shelf-size">{fmtSize(it.size)}</span>
                <button
                  type="button"
                  className="todo-del shelf-row-folder"
                  title={it.missing ? '文件已不在，无法定位' : '在文件夹中显示'}
                  aria-label={it.missing ? `${it.name} 文件已不在，无法定位` : `在文件夹中显示 ${it.name}`}
                  disabled={it.missing}
                  onClick={() => void reveal(it)}
                >
                  <IcoFolder />
                </button>
                {/* 选择模式下不显示单条 ×，避免与勾选误触（SPEC-shelf-batch） */}
                {!selectMode && (
                  <button
                    type="button"
                    className="todo-del"
                    data-shelf-remove-one={it.id}
                    title="从置物架移除"
                    aria-label={`从置物架移除 ${it.name}`}
                    onClick={() => void remove(it.id)}
                  >
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          /* 图标视图：横向一排滚动，两侧箭头（对照截图） */
          <div className="shelf-hscroll">
            {canScroll && (
              <button type="button" className="shelf-scroll-arrow left" title="向左滚" aria-label="向左滚动" onClick={() => scrollBy(-1)}>
                ‹
              </button>
            )}
            <div className="shelf-strip" ref={scrollRef} onScroll={updateCanScroll}>
              <ul className="shelf-grid">
                {items.map((it) => (
                  <li
                    key={it.id}
                    className={`shelf-cell ${it.missing ? 'missing' : ''} ${selectMode ? 'selecting' : ''} ${
                      selectMode && selected.has(it.id) ? 'sel' : ''
                    }`}
                    title={it.missing ? `文件已不在：${it.path}` : it.path}
                    draggable={!it.missing && !selectMode}
                    onDragStart={(e) => {
                      // 选择模式下禁用拖动，避免和点选冲突（SPEC-shelf-batch）
                      if (selectMode) {
                        e.preventDefault()
                        return
                      }
                      // 掐掉 HTML5 拖拽，交给主进程 startDrag 发系统级拖拽：
                      // 同一次拖拽既能落到别的格子换位，也能拖到剪映/资源管理器被收下。
                      e.preventDefault()
                      startShelfDrag(it)
                    }}
                    onDragOver={(e) => {
                      // 网格内换位：只拦截「架内图标拖动」；外部文件拖入必须放行冒泡，
                      // 否则事件在这里被吞、光标变禁止、drop 也被吞掉（架上有东西就放不进来的根因）
                      if (reorderFrom.current === null) return
                      e.preventDefault()
                      e.stopPropagation()
                    }}
                    onDrop={(e) => {
                      // 同上：外部文件拖入时放行，冒泡到岛根 onDropRoot 加入置物架
                      if (reorderFrom.current === null) return
                      e.preventDefault()
                      e.stopPropagation()
                      void reorderTo(it)
                    }}
                  >
                    {selectMode ? (
                      <button
                        type="button"
                        className={`shelf-cell-check ${selected.has(it.id) ? 'on' : ''}`}
                        data-shelf-check={it.id}
                        aria-pressed={selected.has(it.id)}
                        aria-label={`选择 ${it.name}`}
                        onClick={() => toggleSelect(it.id)}
                      >
                        {selected.has(it.id) ? <IcoCheck /> : ''}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="shelf-cell-del"
                        title="移除"
                        aria-label={`移除 ${it.name}`}
                        onClick={() => void remove(it.id)}
                      >
                        ×
                      </button>
                    )}
                    <button
                      type="button"
                      className="shelf-cell-body"
                      title={it.missing ? '文件已不在（点击查看）' : selectMode ? '点击选择' : '双击打开'}
                      onClick={() => {
                        if (selectMode) toggleSelect(it.id)
                        else if (it.missing) void open(it)
                      }}
                      onDoubleClick={() => {
                        if (!selectMode) void open(it)
                      }}
                    >
                      <FileIcon name={it.name} path={it.path} />
                      <span className="shelf-cell-name">{it.name}</span>
                      {it.missing && (
                        <span className="shelf-badge-missing" aria-label="文件已不在">
                          失效
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="shelf-cell-folder"
                      title={it.missing ? '文件已不在，无法定位' : '在文件夹中显示'}
                      aria-label={it.missing ? `${it.name} 文件已不在，无法定位` : `在文件夹中显示 ${it.name}`}
                      disabled={it.missing}
                      onClick={() => void reveal(it)}
                    >
                      <IcoFolder />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            {canScroll && (
              <button type="button" className="shelf-scroll-arrow right" title="向右滚" aria-label="向右滚动" onClick={() => scrollBy(1)}>
                ›
              </button>
            )}
          </div>
        )}
      </div>
      {notice && (
        <div className={`shelf-notice ${notice.kind}`} role="status">
          <span className="shelf-notice-text">{notice.text}</span>
          {notice.removeId && (
            <button
              type="button"
              className="shelf-notice-btn"
              onClick={() => void remove(notice.removeId as string)}
            >
              从架子上移除
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Windows 绝对路径 → 可加载的图片 URL。
 *
 * 为什么不用 file://（2026-11-12 用户反馈「这个图标怎么显示不出来」）：
 * 打包版页面源是 file://，引用 file:// 同源、能加载；但开发预览版页面源是
 * http://localhost:5173，从 http 源引用 file:// 会被 Chromium 底层拦掉，
 * <img> 静默失败、连 CSP 违规都不报，横幅图标就剩一块空灰底。
 * 改用主进程注册的 ldapp:// 自定义协议，两种源下都能加载。
 * 拼接规则必须与 src/main/localFileProtocol.ts 的 localFileUrl() 一致。
 */
function iconUrl(p: string): string {
  return `ldapp://local/${encodeURIComponent(p)}`
}

/** 相对时间：刚刚 / n 分钟前 / n 小时前 / 昨天 / 具体日期 */
function fmtRel(ms: number): string {
  if (!ms) return ''
  const diff = Date.now() - ms
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  const d = new Date(ms)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  const mmdd = `${d.getMonth() + 1}/${d.getDate()}`
  return sameYear ? mmdd : `${d.getFullYear()}/${mmdd}`
}

/** 随手记的时间：当天只显示 HH:mm，更早显示 MM-DD（SPEC-quick-notes） */
function fmtNoteTime(ms: number): string {
  const d = new Date(ms)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 便签颜色序号：按 id 稳定取 0..3（纯展示，不落盘；刷新/重启不变） */
function noteColorIndex(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return h % 4
}

/**
 * 随手记面板（SPEC-quick-notes；polish 补编辑/置顶/搜索；wall 改两列便签墙）。
 *
 * 交互取舍（SPEC-quick-notes-wall）：
 * - 旧版「输入两行 + 常驻搜索 + 每条三个小图标」太挤，图标点击区只有 20px；现在搜索收进页头，
 *   卡片本身是唯一入口，点卡片进整页编辑，置顶/删除放到编辑页底部的大按钮（≥40px）。
 * - 便签墙两列柔和色卡：短想法一眼扫完；正文最多 3 行，完整内容进编辑页看。
 * - **输入框同时是搜索框**（2026-11-28 第三轮，用户提议）:边打字边按正文子串过滤墙上的便签；
 *   不再有单独的放大镜/搜索态；Esc 清空输入。
 * - **输入框只写标题，回车进编辑页**（2026-11-28 第四轮）：标题作为正文第一行带进整页编辑，
 *   光标停在末尾，继续写就是正文；不想写标题就直接点 ＋（空编辑页）。保存仍用编辑页的 Enter/保存。
 * - **输入框可换行 / 光标加粗**（2026-11-28 第五轮）：快速输入恢复成 textarea，Shift+Enter 换行
 *   （Enter 仍进编辑页），高度随内容长到约 3 行；两处输入框都用自绘的 3px 强调色光标。
 * - 编辑沿用待办的手感：Enter 保存、Shift+Enter 换行、Esc 取消；清空后保存视为取消，不删原文。
 * - 键盘事件必须 stopPropagation：岛根节点把 Enter/空格当成展开/收起，不拦会在输入时把岛收走
 *   （US-036 的同类踩坑，待办输入框已处理）。
 */
function NotePanel({
  onCount,
  refreshTick
}: {
  onCount: (n: number) => void
  /** 外部要求重拉列表（SPEC-data-backup-notes：导入完成后刷新）。变化即重拉 */
  refreshTick: number
}): React.JSX.Element {
  const [notes, setNotes] = useState<Note[]>([])
  // 输入框同时是搜索框：draft 既有内容就实时过滤便签墙，回车保存后就清空、过滤随之消失
  const [draft, setDraft] = useState('')
  // 正在整页编辑的条目 id + 草稿；null 表示停在便签墙
  const [openId, setOpenId] = useState<string | null>(null)
  // 新建便签也走同一个编辑页（输入框右侧的「＋」进入）
  const [creating, setCreating] = useState(false)
  const [editDraft, setEditDraft] = useState('')
  // 便签右键菜单：坐标是相对 .note-panel 的布局 px（已除以 ZOOM）
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  // 输入法：组合期间的 Enter 是「确认候选」，不能直接保存，也不能让它插换行；
  // 挡掉默认行为，等 compositionend 把最终文本写进 state 后再保存（2026-11-28 实测：
  // 组合中按 Enter 会插一个换行且不保存，用户报「回车换行」）。
  const composingRef = useRef(false)
  // Enter 在组合期间按下时要执行的保存动作（新建/编辑共用一套输入法处理）
  const pendingActionRef = useRef<(() => void) | null>(null)
  const pendingTimerRef = useRef<number | null>(null)
  const fallbackTimerRef = useRef<number | null>(null)
  // 组合结束后的那一次换行插入（Enter 的默认动作）要挡掉，否则清空输入框后又冒出一个换行
  const blockLineBreakRef = useRef(false)
  const blockTimerRef = useRef<number | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const editRef = useRef<HTMLTextAreaElement | null>(null)
  const wallRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  // 组合期间收到 Enter：记下要做的保存动作，等组合结束再执行；1.5s 内没结束就作废。
  // 另外 250ms 时兜底：有些输入法不补 compositionend，但组合已经结束（composingRef 已复位），
  // 这时直接保存；仍在组合中就继续等，不误存候选词。
  const markPendingEnter = (after: () => void): void => {
    pendingActionRef.current = after
    if (pendingTimerRef.current !== null) window.clearTimeout(pendingTimerRef.current)
    if (fallbackTimerRef.current !== null) window.clearTimeout(fallbackTimerRef.current)
    fallbackTimerRef.current = window.setTimeout(() => {
      fallbackTimerRef.current = null
      if (!pendingActionRef.current || composingRef.current) return
      const run = pendingActionRef.current
      pendingActionRef.current = null
      window.setTimeout(run, 0)
    }, 250)
    pendingTimerRef.current = window.setTimeout(() => {
      pendingActionRef.current = null
      pendingTimerRef.current = null
    }, 1500)
  }

  // 组合中按 Enter 后，浏览器还会补一次「插入换行」的 beforeinput；只挡它，不挡输入法提交。
  // 用原生捕获监听：React 的 onBeforeInput 对 textarea 的 insertLineBreak 实测不触发。
  const blockLineBreakSoon = (): void => {
    blockLineBreakRef.current = true
    if (blockTimerRef.current !== null) window.clearTimeout(blockTimerRef.current)
    blockTimerRef.current = window.setTimeout(() => {
      blockLineBreakRef.current = false
      blockTimerRef.current = null
    }, 400)
  }

  useEffect(() => {
    const onBefore = (e: Event): void => {
      const type = (e as InputEvent).inputType
      if (blockLineBreakRef.current && (type === 'insertLineBreak' || type === 'insertParagraph')) {
        e.preventDefault()
        blockLineBreakRef.current = false
      }
    }
    document.addEventListener('beforeinput', onBefore, true)
    return () => document.removeEventListener('beforeinput', onBefore, true)
  }, [])

  const onCompositionEnd = (): void => {
    composingRef.current = false
    const action = pendingActionRef.current
    if (!action) return
    pendingActionRef.current = null
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current)
      pendingTimerRef.current = null
    }
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current)
      fallbackTimerRef.current = null
    }
    // 让 React 先吃掉 compositionend 之后的最终 input，再保存
    window.setTimeout(action, 0)
  }

  useEffect(() => {
    let alive = true
    void window.island.notesList().then((list) => {
      if (alive) setNotes(list)
    })
    return () => {
      alive = false
    }
    // refreshTick 变化时重拉（导入数据后）；挂载时也拉一次
  }, [refreshTick])

  useEffect(() => {
    onCount(notes.length)
  }, [notes.length, onCount])

  // 输入即过滤：每敲一个字把墙滚回顶部，保证匹配项在视野里
  useEffect(() => {
    if (draft.trim()) wallRef.current?.scrollTo({ top: 0 })
  }, [draft])

  // 进入编辑页时聚焦并把光标放到末尾（新建、编辑都如此）。
  // 2026-11-28 用户「标签不要一打开，字体就是全选状态」：旧版编辑已有便签会 el.select()
  // 全选正文，一打字就整段覆盖；现在只在末尾落光标，想全选可以 Ctrl+A。
  useEffect(() => {
    if (!openId && !creating) return
    const el = editRef.current
    if (!el) return
    el.focus()
    const end = el.value.length
    el.setSelectionRange(end, end)
  }, [openId, creating])

  // 右键菜单：点菜单外或 Esc 关闭；Esc 用捕获阶段，避免触发岛根节点的收起
  useEffect(() => {
    if (!menu) return
    const onDown = (e: MouseEvent): void => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setMenu(null)
      }
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [menu])

  /** 输入框（标题）回车：带着标题进整页编辑，不直接落盘；空标题不动作 */
  const composeFromInput = (): void => {
    const text = (inputRef.current?.value ?? draft).trim()
    if (!text) return
    startCompose(text)
  }

  const closeEditor = (): void => {
    setOpenId(null)
    setCreating(false)
  }

  const remove = async (id: string): Promise<void> => {
    setNotes(await window.island.notesRemove(id))
    closeEditor()
  }

  const togglePin = async (id: string): Promise<void> => {
    setNotes(await window.island.notesTogglePin(id))
  }

  const openNote = (n: Note): void => {
    setMenu(null)
    setCreating(false)
    setEditDraft(n.text)
    setOpenId(n.id)
  }

  /** 进整页新建：标题/输入框里已打的字带进编辑页。不在这里清空 draft——
      取消编辑返回时，用户打的字还在输入框里。 */
  const startCompose = (text?: string): void => {
    setMenu(null)
    setOpenId(null)
    setEditDraft((text ?? inputRef.current?.value ?? draft).trim())
    setCreating(true)
  }

  const saveEdit = async (): Promise<void> => {
    // 直接读 textarea 的当前值：输入法刚确认的字可能还没进 React state
    const text = (editRef.current?.value ?? editDraft).trim()
    // 空白不入库：新建等于放弃，编辑等于取消（不删原文）
    if (!text) {
      closeEditor()
      return
    }
    if (creating) {
      setNotes(await window.island.notesAdd(text))
      closeEditor()
      // 从输入框带进来的草稿已经存成便签，清掉过滤
      setDraft('')
      requestAnimationFrame(() => wallRef.current?.scrollTo({ top: 0 }))
      return
    }
    const id = openId
    if (!id) return
    setNotes(await window.island.notesEdit(id, text))
    closeEditor()
  }

  /** 卡片右键：在岛内弹出便签自己的菜单，不再冒泡到岛根节点的应用菜单 */
  const openNoteMenu = (e: React.MouseEvent, n: Note): void => {
    e.preventDefault()
    e.stopPropagation()
    const rect = panelRef.current?.getBoundingClientRect()
    if (!rect) return
    // clientX/Y 与 rect 都是缩放后的视觉 px；菜单用绝对定位写在 zoom 0.75 的容器里，除以 ZOOM
    const x = (e.clientX - rect.left) / ZOOM
    const y = (e.clientY - rect.top) / ZOOM
    const w = panelRef.current?.clientWidth ?? 0
    const h = panelRef.current?.clientHeight ?? 0
    setMenu({
      id: n.id,
      x: Math.max(4, Math.min(x, w - 104)),
      y: Math.max(4, Math.min(y, h - 150))
    })
  }

  const copyNote = (n: Note): void => {
    void window.island.clipboardWriteText(n.text)
    setMenu(null)
  }

  // 输入框即搜索框：按正文子串过滤（不区分大小写）
  const q = draft.trim().toLowerCase()
  const sorted = [...notes]
    .filter((n) => !q || n.text.toLowerCase().includes(q))
    .sort((a, b) => {
      const pa = a.pinned ? 1 : 0
      const pb = b.pinned ? 1 : 0
      if (pa !== pb) return pb - pa
      return b.createdAt - a.createdAt
    })
  const current = openId ? notes.find((n) => n.id === openId) : undefined

  // ---------- 整页编辑（新建与编辑共用） ----------
  if (creating || current) {
    return (
      <div className="note-editor">
        <div className="note-editor-head">
          <button
            type="button"
            className="note-editor-back"
            title="返回便签墙"
            aria-label="返回便签墙"
            onClick={closeEditor}
          >
            ‹ 返回
          </button>
          <span className="note-editor-title">
            <IcoPencil />
            {creating ? '新建便签' : '编辑便签'}
          </span>
          {!creating && current && <span className="note-editor-time">{fmtNoteTime(current.createdAt)}</span>}
        </div>
        <div className="note-editor-field">
          <textarea
            ref={editRef}
            className="note-editor-input"
            value={editDraft}
            placeholder="写点什么…回车保存"
            aria-label={creating ? '新建随手记' : '编辑随手记'}
            onChange={(e) => setEditDraft(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={onCompositionEnd}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter' && !e.shiftKey) {
                if (composingRef.current || e.nativeEvent.isComposing) {
                  // 组合中的 Enter 交给输入法确认候选；只挡随后补进来的换行，组合结束后再保存
                  markPendingEnter(() => void saveEdit())
                  blockLineBreakSoon()
                  return
                }
                e.preventDefault()
                void saveEdit()
              }
              if (e.key === 'Escape') {
                e.stopPropagation() // Esc 另有「收起岛」的全局监听，编辑框内只取消编辑
                closeEditor()
              }
            }}
          />
        </div>
        <div className="note-editor-actions">
          {!creating && current && (
            <>
              <button
                type="button"
                className={`note-editor-pin ${current.pinned ? 'on' : ''}`}
                title={current.pinned ? '取消置顶' : '置顶'}
                aria-label={current.pinned ? '取消置顶' : '置顶'}
                aria-pressed={!!current.pinned}
                onClick={() => void togglePin(current.id)}
              >
                <IcoPin />
                <span>{current.pinned ? '取消置顶' : '置顶'}</span>
              </button>
              <button
                type="button"
                className="note-editor-del"
                title="删除"
                aria-label="删除这条随手记"
                onClick={() => void remove(current.id)}
              >
                <span className="note-editor-del-x">×</span>
                <span>删除</span>
              </button>
            </>
          )}
          <button type="button" className="note-editor-save" onClick={() => void saveEdit()}>
            保存
          </button>
        </div>
      </div>
    )
  }

  // ---------- 便签墙 ----------
  return (
    <div className="note-panel" ref={panelRef}>
      {/* 输入框即搜索框：打字实时过滤便签墙；回车带着标题进整页编辑，Shift+回车换行 */}
      <div className="note-add">
        <div className="note-field">
          <textarea
            ref={inputRef}
            className="note-input"
            rows={1}
            value={draft}
            placeholder="写点什么…回车编辑"
            aria-label="写标题，回车进入编辑，Shift+回车换行；输入时同时过滤便签"
            onChange={(e) => setDraft(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={onCompositionEnd}
            onKeyDown={(e) => {
              // 拦住冒泡：岛根节点见到 Enter/空格会 toggle() 收起岛（US-036 踩坑）
              e.stopPropagation()
              if (e.key === 'Enter' && !e.shiftKey) {
                if (composingRef.current || e.nativeEvent.isComposing) {
                  // 输入法组合中：Enter 先确认候选；组合结束后再带着标题进编辑页
                  markPendingEnter(composeFromInput)
                  blockLineBreakSoon()
                  return
                }
                e.preventDefault()
                composeFromInput()
              }
              if (e.key === 'Escape') {
                e.stopPropagation() // 岛根节点把 Esc 当收起；这里只清空输入
                setDraft('')
              }
            }}
          />
        </div>
        <button
          type="button"
          className="note-compose-btn"
          title="新建便签"
          aria-label="新建便签"
          onClick={() => startCompose()}
        >
          ＋
        </button>
      </div>
      <div className={`note-wall ${sorted.length === 0 ? 'empty' : ''}`} ref={wallRef}>
        {sorted.map((n) => (
          <button
            type="button"
            key={n.id}
            className={`note-sticky c${noteColorIndex(n.id)} ${n.pinned ? 'pinned' : ''}`}
            title={n.text}
            aria-label={`打开随手记：${n.text}`}
            onClick={() => openNote(n)}
            onContextMenu={(e) => openNoteMenu(e, n)}
          >
            <span className="note-text">{n.text}</span>
            <span className="note-foot">
              <span className="note-time">{fmtNoteTime(n.createdAt)}</span>
              {n.pinned && (
                <span className="note-pin-mark" title="已置顶">
                  <IcoPin />
                </span>
              )}
            </span>
          </button>
        ))}
        {sorted.length === 0 && (
          <div className="note-empty">
            {q ? '没有匹配 · 回车进入编辑' : '还没有随手记，想到什么就写下来'}
          </div>
        )}
      </div>
      {menu &&
        (() => {
          const n = notes.find((x) => x.id === menu.id)
          if (!n) return null
          return (
            <div
              ref={menuRef}
              className="note-menu"
              style={{ left: menu.x, top: menu.y }}
              role="menu"
              aria-label="便签操作"
              onClick={(e) => e.stopPropagation()}
            >
              <button type="button" role="menuitem" onClick={() => openNote(n)}>
                编辑
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void togglePin(n.id)
                  setMenu(null)
                }}
              >
                {n.pinned ? '取消置顶' : '置顶'}
              </button>
              <button type="button" role="menuitem" onClick={() => copyNote(n)}>
                复制
              </button>
              <button
                type="button"
                role="menuitem"
                className="danger"
                onClick={() => {
                  void remove(n.id)
                  setMenu(null)
                }}
              >
                删除
              </button>
            </div>
          )
        })()}
    </div>
  )
}

/** 通知面板：读取 Windows 通知中心历史（toast），点条目尝试打开来源应用 */
function NotifyPanel({
  onUnread,
  refreshTick,
  onOpenUpdate,
}: {
  onUnread: (n: number) => void
  refreshTick: number
  /** 点「（有新版本）」：收起岛并打开设置「常规」的更新行 */
  onOpenUpdate: () => void
}): React.JSX.Element {
  const [items, setItems] = useState<NotifyItem[]>([])
  const [loaded, setLoaded] = useState(false)
  // 已读水位（美化-04）：order > lastOrder 的条目算未读，画蓝点
  const [lastOrder, setLastOrder] = useState(0)
  // 通知总开关（SPEC-preview-feedback-2）：关闭时列表恒空，空态换成「通知已关闭」
  const [notifyEnabled, setNotifyEnabled] = useState(true)
  // 有新版本时在标题旁标黄（用户 2026-11-19）：挂载时取一次状态，之后跟随主进程广播
  const [updateVersion, setUpdateVersion] = useState('')
  const notifyListRef = useRef<HTMLUListElement | null>(null)
  // 相对时间（"5 分钟前"）每 30s 重算一次，避免开着不动时间变陈旧
  const [, tickNow] = useState(0)

  useEffect(() => {
    const apply = (s: UpdateState): void => {
      const show =
        s.stage === 'available' ||
        s.stage === 'downloading' ||
        s.stage === 'paused' ||
        s.stage === 'ready'
      setUpdateVersion(show ? s.version ?? '' : '')
    }
    void window.island.updateGetState().then(apply)
    return window.island.onUpdateState(apply)
  }, [])

  useEffect(() => {
    void window.island.notifyRefresh().then((r: NotifyListResult) => {
      setItems(r.items)
      setLastOrder(r.lastOrder ?? 0)
      setNotifyEnabled(r.enabled !== false)
      onUnread(r.unread)
      setLoaded(true)
    })
  }, [onUnread, refreshTick]) // refreshTick 变化（展开期间有新消息）→ 重拉列表

  // 图标是主进程后台队列一张张补的（每张要起一次 PowerShell，不能再同步做）：
  // 补完会把带图的整份列表推过来，这里直接套用——不重拉 IPC、不重放淡入、不动已读水位。
  useEffect(() => {
    return window.island.onNotifyIconsUpdated((r: NotifyListResult) => {
      setItems(r.items)
      setLastOrder(r.lastOrder ?? 0)
      setNotifyEnabled(r.enabled !== false)
      onUnread(r.unread)
      setLoaded(true)
    })
  }, [onUnread])

  useEffect(() => {
    const id = window.setInterval(() => tickNow((n) => n + 1), 30_000)
    return () => window.clearInterval(id)
  }, [])

  // 标记已读后要拿到新的已读水位才能把蓝点消掉：notify:mark-read 只回未读数，
  // 这里再拉一次 notify:list（读的是内存缓存，很轻）把 items/lastOrder/unread 一起刷新。
  const markRead = useCallback(() => {
    void window.island.notifyMarkRead().then(() => {
      void window.island.notifyList().then((r: NotifyListResult) => {
        setItems(r.items)
        setLastOrder(r.lastOrder ?? 0)
        setNotifyEnabled(r.enabled !== false)
        onUnread(r.unread)
      })
    })
  }, [onUnread])

  const clearAll = useCallback(() => {
    void window.island.notifyClearAll().then((r: NotifyListResult) => {
      setItems(r.items)
      setLastOrder(r.lastOrder ?? 0)
      onUnread(r.unread)
    })
  }, [onUnread])

  const openOne = useCallback(
    (it: NotifyItem) => {
      void window.island.notifyOpenSource(it.app, it.launch)
      markRead()
    },
    [markRead]
  )

  // ===== 单级堆叠（SPEC-notify-icon-and-single-group）=====
  // 只按 app 分组一层；点开应用直接平铺该应用的全部具体通知，不再按 title 细分会话。
  // 纯渲染层变换——items 顺序即到达序（新→旧），分组保留该序取每组最新。
  // （旧版 US-040 是两级堆叠：组内再按标题分「会话」，用户 2026-11-14 要求只分一次。）
  const visibleItems = useMemo(() => items.filter((it) => it.title || it.body), [items])
  const groups = useMemo(() => {
    const byApp = new Map<string, NotifyItem[]>()
    for (const it of visibleItems) {
      const arr = byApp.get(it.app)
      if (arr) arr.push(it)
      else byApp.set(it.app, [it])
    }
    // 组内保持新→旧；组间按最新通知时间倒序（插入序即最新序，Map 保序）
    return [...byApp.values()].map((list) => ({
      app: list[0].app,
      appLabel: list[0].appLabel,
      icon: list[0].icon,
      list
    }))
  }, [visibleItems])
  // 滚轮一次一组通知（SPEC-preview-feedback-1）
  useStepWheel(notifyListRef, 'y', groups.length)

  // 展开状态：只保留一级 key=app（删掉旧版 US-040 的二级会话展开态）
  const [openApps, setOpenApps] = useState<Set<string>>(new Set())

  const toggleApp = useCallback((app: string) => {
    setOpenApps((prev) => {
      const next = new Set(prev)
      if (next.has(app)) next.delete(app)
      else next.add(app)
      return next
    })
  }, [])

  /**
   * 条目右侧那一列（美化-04）：相对时间 + 未读蓝点（蓝点固定在最右端）。
   * 2026-11-11 用户实机反馈后调整：①去掉原来的「打开」按钮（点了没效果，正文点击已经能打开，
   * 组条目的正文点击被「展开/收起」占用，要打开就展开到具体条目再点）；②蓝点从时间左边
   * 挪到时间右边，成为整行的最右端标记，扫一眼就能看出哪几条没读。
   * 2026-11-16 用户 m03042「可以把主干下面的这个时间给去掉」：组条目（主干）不再显示时间，
   * 只留未读蓝点——组内每条自己带时间，展开就能看到，主干那条反而和图标/标题挤在一起。
   */
  const renderSide = (arrival: number, unread: boolean, showTime = true): React.JSX.Element => (
    <span className="notify-side">
      {showTime && <span className="notify-time">{fmtRel(arrival)}</span>}
      {unread && <i className="notify-unread" title="未读" />}
    </span>
  )

  /**
   * 图标区（SPEC-notify-icon-and-single-group）：每条通知左侧固定一个方块。
   * 有真图标 → img.notify-icon；解析不到图标 → 应用名首字的中性占位方块（title 显示完整应用名）。
   * count>1 时图标右上角浮计数徽标（该应用堆叠了几条）。
   * 占位方块特意用独立类名 .notify-icon-fallback，不复用 .notify-icon，
   * 这样「图标真的解码出来了」这类只针对真 <img> 的断言不会把它算进去。
   */
  const renderIcon = (icon: string | null, app: string, count: number): React.JSX.Element => (
    <span className="notify-icon-wrap">
      {icon ? (
        <img className="notify-icon" src={iconUrl(icon)} alt="" aria-hidden="true" />
      ) : (
        <span className="notify-icon-fallback" title={app} aria-label={app}>{app.slice(0, 1)}</span>
      )}
      {count > 1 && <span className="notify-badge">{count}</span>}
    </span>
  )

  return (
    <div className="todo-panel">
      <div className="shelf-toolbar">
        <span className="shelf-count">
          {visibleItems.length > 0 ? `${visibleItems.length} 条通知` : ''}
          {updateVersion !== '' && (
            <button
              type="button"
              className="shelf-update-hint"
              title={`新版本 ${updateVersion} 可用，点击打开设置更新`}
              onClick={onOpenUpdate}
            >
              （有新版本）
            </button>
          )}
        </span>
        <span className="shelf-toolbar-spacer" />
        <button
          type="button"
          className="todo-del"
          title="全部标为已读（消除收起态红点）"
          aria-label="全部标为已读"
          onClick={markRead}
          disabled={visibleItems.length === 0}
        >
          已读
        </button>
        <button
          type="button"
          className="todo-del"
          title="清空列表（之后旧通知不再显示，新通知照常）"
          aria-label="清空通知列表"
          onClick={clearAll}
          disabled={visibleItems.length === 0}
        >
          清空
        </button>
      </div>
      {visibleItems.length === 0 ? (
        <div className="notify-empty">
          <div className="notify-empty-inner">
            {loaded ? (
              <>
                <svg viewBox="0 0 24 24" className="notify-empty-icon" aria-hidden="true">
                  <path
                    d="M12 3a6 6 0 0 0-6 6v3.2l-1.6 2.7a.9.9 0 0 0 .77 1.35h13.66a.9.9 0 0 0 .77-1.35L18 12.2V9a6 6 0 0 0-6-6z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                  />
                  <path d="M10 19.5a2 2 0 0 0 4 0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
                <span className="shelf-drop-hint">{notifyEnabled ? '暂无通知' : '通知已关闭'}</span>
                <span className="notify-empty-sub">
                  {notifyEnabled ? '应用弹过通知后会出现在这里' : '在设置 → 常规里重新打开'}
                </span>
              </>
            ) : (
              /* 加载骨架条（baseline-ui：结构化骨架优于纯文案） */
              <div className="notify-skeleton" aria-busy="true" aria-label="通知加载中">
                <div className="notify-skel-row" />
                <div className="notify-skel-row" />
                <div className="notify-skel-row" />
              </div>
            )}
          </div>
        </div>
      ) : (
        <ul className="notify-list" ref={notifyListRef}>
          {/* 单级堆叠（SPEC-notify-icon-and-single-group）：只按应用分一层；点开直接平铺该应用的全部通知，不再按标题细分会话 */}
          {groups.map((g) => {
            const latest = g.list[0]
            const isOpen = openApps.has(g.app)
            return (
              <li key={g.app} className="notify-item notify-group">
                <button
                  type="button"
                  className="notify-body has-icon"
                  title={isOpen ? '点击收起该应用的通知' : '点击展开该应用的通知'}
                  aria-expanded={isOpen}
                  onClick={() => toggleApp(g.app)}
                >
                  {renderIcon(g.icon, g.appLabel, g.list.length)}
                  <span className="notify-main">
                    {/* 应用名与标题同排（2026-11-16 用户 m00795「只显示 3 条」）：
                        原来应用名单独占一行，导致没图标的条目 3 行、有图标的 2 行，
                        行高不一致时按固定高度裁切会切掉第 3 条。同排后行高统一。 */}
                    <span className="notify-line">
                      {!g.icon && <span className="notify-app">{g.appLabel}</span>}
                      <span className="notify-title">
                        <span className="notify-title-text">{latest.title}</span>
                        {g.list.length > 1 && <span className="notify-more-hint">（等 {g.list.length} 条）</span>}
                      </span>
                    </span>
                    {latest.body && <span className="notify-text">{latest.body}</span>}
                  </span>
                </button>
                {renderSide(latest.arrival, latest.order > lastOrder, false)}
                {isOpen && (
                  <ul className="notify-sublist">
                    {g.list.map((it) => (
                      <li key={it.id} className="notify-item notify-leaf">
                        <button
                          type="button"
                          className="notify-body has-icon"
                          title="点击打开来源应用"
                          onClick={() => openOne(it)}
                        >
                          {renderIcon(it.icon, it.appLabel, 1)}
                          <span className="notify-main">
                            <span className="notify-line">
                              {!it.icon && <span className="notify-app">{it.appLabel}</span>}
                              <span className="notify-title"><span className="notify-title-text">{it.title}</span></span>
                            </span>
                            {it.body && <span className="notify-text">{it.body}</span>}
                          </span>
                        </button>
                        {renderSide(it.arrival, it.order > lastOrder)}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** 月历：本月网格（周一为首），今天实心高亮，有安排的日子底部一个小蓝点，可点选日期 */
function MonthCalendar({
  selected,
  onSelect,
  markedDays,
}: {
  selected: string // YYYY-MM-DD
  onSelect: (day: string) => void
  markedDays: Set<string> // 有安排的日子
}): React.JSX.Element {
  const [viewYear, setViewYear] = useState(() => Number(selected.slice(0, 4)))
  const [viewMonth, setViewMonth] = useState(() => Number(selected.slice(5, 7)) - 1) // 0-based

  const todayKey = (() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()

  // 本月网格：补齐周一为首列的前导空位
  const cells: (number | null)[] = (() => {
    const first = new Date(viewYear, viewMonth, 1)
    const lead = (first.getDay() + 6) % 7 // 周一=0
    const days = new Date(viewYear, viewMonth + 1, 0).getDate()
    return [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)]
  })()

  const dayKey = (day: number): string =>
    `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`

  const shiftMonth = (dir: number): void => {
    const m = viewMonth + dir
    setViewYear((y) => y + Math.floor(m / 12))
    setViewMonth(((m % 12) + 12) % 12)
  }

  // 选中日的「日」并进月历标题（SPEC-calendar-date-in-title，用户 2026-11-18 指出右栏
  // 「11月18日」与标题「2026年11月」月份重复）。翻到别的月份时不显示不属于该月的日号，
  // 否则会出现「2026年12月 18日」这种误导。
  const selectedInView = selected.startsWith(`${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-`)

  return (
    <div className="cal">
      <div className="cal-head">
        <button type="button" className="cal-nav" title="上个月" aria-label="上个月" onClick={() => shiftMonth(-1)}>
          ‹
        </button>
        <span className="cal-title">
          {viewYear}年{viewMonth + 1}月
          {selectedInView ? ` ${Number(selected.slice(8, 10))}日` : ''}
        </span>
        <button type="button" className="cal-nav" title="下个月" aria-label="下个月" onClick={() => shiftMonth(1)}>
          ›
        </button>
      </div>
      <div className="cal-grid cal-week">
        {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
          <span key={w} className="cal-weekday">
            {w}
          </span>
        ))}
      </div>
      <div className="cal-grid">
        {cells.map((day, i) => {
          if (day === null) return <span key={`e${i}`} />
          const key = dayKey(day)
          const has = markedDays.has(key)
          return (
            <button
              key={day}
              type="button"
              className={`cal-day ${key === todayKey ? 'today' : ''} ${key === selected ? 'selected' : ''}`}
              aria-label={`选择 ${viewMonth + 1} 月 ${day} 日`}
              onClick={() => onSelect(key)}
            >
              {day}
              {has && <i className="cal-mark" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** 日程面板：左月历 + 右当日安排（日程+待办混排），可带时间（到点弹系统提醒） */
function SchedulePanel({ refreshTick }: { refreshTick: number }): React.JSX.Element {
  const [items, setItems] = useState<ScheduleItem[]>([])
  const [todos, setTodos] = useState<Todo[]>([])
  const [text, setText] = useState('')
  // 可选时间（HH:mm 或空）：时钟图标按钮展开自绘深色时间选择面板（原生选择器白底割裂，不用）
  const [time, setTime] = useState('')
  // 时间选择面板开关
  const [timePop, setTimePop] = useState(false)
  const timePopRef = useRef<HTMLDivElement>(null)
  // 选中的日期（YYYY-MM-DD，默认今天）
  const [selDay, setSelDay] = useState<string>(() => localDayKey())
  // 当日安排浮层（SPEC-schedule-day-popover，2026-11-24 用户要求日程页只留日历）：
  // 点某一天才弹出，浮层里看/加安排；再点同一天、点浮层外或按 Esc 收起。
  // 浮层常驻 DOM（用 visibility 隐藏），旧的 6 个 e2e 脚本直接查 .sched-input / .sched-list，
  // 不依赖「先点日期」这一步。
  const [dayOpen, setDayOpen] = useState(false)
  const dayPopRef = useRef<HTMLDivElement>(null)
  // 行内编辑（与待办页双击编辑同款交互）：editingSchedId 是正在编辑的日程 id
  const [editingSchedId, setEditingSchedId] = useState<string | null>(null)
  const [schedEditDraft, setSchedEditDraft] = useState('')
  // 当日列表超长时岛内滚动，新加的条目可能在可视区外 → 加完滚到底（US-037）
  const schedListRef = useRef<HTMLUListElement | null>(null)

  const startSchedEdit = useCallback((it: ScheduleItem) => {
    setEditingSchedId(it.id)
    setSchedEditDraft(it.text)
  }, [])

  const commitSchedEdit = useCallback(async () => {
    const id = editingSchedId
    const t = schedEditDraft.trim()
    setEditingSchedId(null)
    if (!id || !t) return // 空文本视为取消，不误清内容
    setItems(await window.island.scheduleEdit(id, { text: t }))
  }, [editingSchedId, schedEditDraft])

  useEffect(() => {
    void window.island.scheduleList().then(setItems)
    void window.island.todosList().then(setTodos)
    // refreshTick 变化时重拉（导入数据后）；挂载时也拉一次
  }, [refreshTick])

  // 时间面板开着时，点面板外自动收起
  useEffect(() => {
    if (!timePop) return
    const onDown = (e: MouseEvent): void => {
      if (!timePopRef.current?.contains(e.target as Node)) setTimePop(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [timePop])
  // 滚轮一次一格，保证每个小时/分钟都停得下来（SPEC-time-picker-wheel）
  useTimePopWheel(timePopRef, timePop)

  // 当日安排浮层开着时：点浮层外收起；按 Esc 收起（用冒泡阶段，编辑框自己的 Esc 会先 stopPropagation）
  useEffect(() => {
    if (!dayOpen) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (dayPopRef.current?.contains(t)) return
      // 点日历里的其他日期：由 pickDay 换日期并保持浮层开着，不算「点外面」
      if ((t as Element).closest?.('.cal')) return
      setDayOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setDayOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [dayOpen])

  // 点日期：换选中日并张开浮层；再点同一天则收起
  const pickDay = useCallback(
    (day: string) => {
      if (dayOpen && day === selDay) {
        setDayOpen(false)
        return
      }
      setSelDay(day)
      setDayOpen(true)
    },
    [dayOpen, selDay]
  )

  const add = useCallback(() => {
    const t = text.trim()
    if (!t) return
    void window.island.scheduleAdd(t, time || null, selDay).then((list) => {
      setItems(list)
      setText('')
      setTime('')
      setTimePop(false)
      // 列表超长时新条目会滚出可视区——滚到底让用户看见它加上了（US-037；
      // 新条目带时间时排在时间组里，滚到底不一定精确盖住它，但多数场景（无时间）在尾部）
      requestAnimationFrame(() => schedListRef.current?.scrollTo({ top: schedListRef.current.scrollHeight }))
    })
  }, [text, time, selDay])

  const toggle = useCallback((id: string) => {
    void window.island.scheduleToggle(id).then(setItems)
  }, [])

  const toggleTodo = useCallback((id: string) => {
    void window.island.todosToggle(id).then(setTodos)
  }, [])

  const remove = useCallback((id: string) => {
    void window.island.scheduleRemove(id).then(setItems)
  }, [])

  // 今天（本地时区），用于「待办只在今天混排」与过期判定
  const todayKey = localDayKey()
  // 日历上「有安排」的日子：只用来画底部小蓝点，格子里不放文字。
  // 2026-11-11 用户实机反馈：格内小标签会把那一行撑高、破坏对齐，改回只标一个点。
  const markedDays = useMemo(() => new Set<string>(items.map((it) => it.day)), [items])
  // 选中日当天的日程（按 done / 时间排序）
  const dayItems = items.filter((it) => it.day === selDay)
  const schedSorted = [...dayItems].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1
    if (a.time && b.time) return a.time.localeCompare(b.time)
    if (a.time) return -1
    if (b.time) return 1
    return a.createdAt - b.createdAt
  })
  // 待办不分日期，只在看「今天」时与日程混排，避免被误当成那一天的待办
  const showTodos = selDay === todayKey
  const todoSorted = showTodos ? [...todos].sort((a, b) => Number(a.done) - Number(b.done)) : []
  // 滚轮一次一行（SPEC-preview-feedback-1）
  useStepWheel(schedListRef, 'y', `${schedSorted.length}-${todoSorted.length}`)
  const hm = formatClock(new Date())

  return (
    <div className="sched-split">
      {/* 整页只有月历；当日安排在点日期后弹出的浮层里（SPEC-schedule-day-popover） */}
      <MonthCalendar selected={selDay} onSelect={pickDay} markedDays={markedDays} />
      <div
        ref={dayPopRef}
        className={`sched-day ${dayOpen ? 'open' : ''}`}
        aria-hidden={!dayOpen}
      >
        <div className="sched-day-head">
          <span className="sched-day-sub">
            {/* 浮层会盖住月历下半部，选中日期写在这里，用户一眼知道这是哪天 */}
            {Number(selDay.slice(5, 7))}月{Number(selDay.slice(8, 10))}日 · {dayItems.length} 条日程 ·{' '}
            {showTodos ? `${todos.length} 条待办` : '待办只在今天'}
          </span>
          <button
            type="button"
            className="sched-day-close"
            title="收起"
            aria-label="收起当日安排"
            onClick={() => setDayOpen(false)}
          >
            收起
          </button>
        </div>
        {/* 添加任务的功能已按 2026-11-24 用户要求挪到待办页（可选日期），这里不再显示输入行。
            但保留 DOM（display:none）给旧 e2e：5 个日程脚本靠 .sched-input / .todo-add-btn 造数据。
            用户点不到、看不到，键盘也聚焦不到。 */}
        <div className="sched-add sched-add-compat">
          <input
            className="sched-input"
            placeholder="加个安排…"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // 拦住冒泡：岛根 onKeyDown 见到 Enter/空格会 toggle() 收起岛（US-036 踩坑，
              // 日程页输入框与待办页同修：空格选字/回车提交都会冒泡）
              e.stopPropagation()
              if (e.key === 'Enter') add()
            }}
          />
          {/* 时钟按钮：展开自绘深色时间选择面板，选过时间后高亮显示，再点可收起 */}
          <button
            type="button"
            className={`sched-time-btn ${time ? 'picked' : ''} ${timePop ? 'open' : ''}`}
            title={time ? `已选 ${time}，点击重选` : '可选：到点前提醒'}
            aria-label={time ? `已选时间 ${time}，点击重选` : '选择提醒时间'}
            aria-expanded={timePop}
            onClick={() => setTimePop((v) => !v)}
          >
            <IcoClock />
          </button>
          <button type="button" className="todo-add-btn" title="添加日程" aria-label="添加日程" onClick={add}>
            +
          </button>
          {/* 自绘时间选择面板：小时/分钟两列，深色风格与岛一致 */}
          {timePop && (
            <div className="sched-time-pop" ref={timePopRef}>
              <div className="time-pop-head">
                <span>{time ? `已选 ${time}` : '选择提醒时间'}</span>
                {time && (
                  <button type="button" className="time-pop-clear" onClick={() => { setTime(''); }}>
                    清除
                  </button>
                )}
              </div>
              <div className="time-pop-cols">
                <div className="time-pop-col">
                  {Array.from({ length: 24 }, (_, h) => (
                    <button
                      key={h}
                      type="button"
                      className={`time-pop-cell ${time.slice(0, 2) === String(h).padStart(2, '0') ? 'picked' : ''}`}
                      onClick={() => setTime((prev) => `${String(h).padStart(2, '0')}${prev.slice(2) || ':00'}`)}
                    >
                      {String(h).padStart(2, '0')}
                    </button>
                  ))}
                </div>
                <div className="time-pop-col">
                  {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`time-pop-cell ${time.slice(3) === String(m).padStart(2, '0') ? 'picked' : ''}`}
                      onClick={() => setTime((prev) => `${prev.slice(0, 2) || '08'}:${String(m).padStart(2, '0')}`)}
                    >
                      {String(m).padStart(2, '0')}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
        {schedSorted.length === 0 && todoSorted.length === 0 ? (
          <div className="notify-empty">
            <div className="notify-empty-inner">
              <svg viewBox="0 0 24 24" className="notify-empty-icon" aria-hidden="true">
                <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M3.5 9.5h17" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 3v4M16 3v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <span className="shelf-drop-hint">这一天还没有安排</span>
              {/* 日程页已不再提供添加（2026-11-24），这里不能再引导用户「加一条」 */}
              <span className="notify-empty-sub">在「待办」里选日期添加</span>
            </div>
          </div>
        ) : (
          <ul className="todo-list sched-list" ref={schedListRef}>
            {schedSorted.map((it) => (
              <li key={`s${it.id}`} className={`todo-item ${it.done ? 'done' : ''}`}>
                <button
                  type="button"
                  className={`todo-check ${it.done ? 'checked' : ''}`}
                  title={it.done ? '标记为未完成' : '标记为已完成'}
                  aria-label={it.done ? `标记日程 ${it.text} 为未完成` : `标记日程 ${it.text} 为已完成`}
                  onClick={() => void toggle(it.id)}
                >
                  {it.done ? <IcoCheck /> : ''}
                </button>
                {it.time && (
                  <span
                    className={`sched-badge ${
                      !it.done && (it.day < todayKey || (it.day === todayKey && it.time <= hm)) ? 'sched-past' : ''
                    }`}
                  >
                    {it.time}
                  </span>
                )}
                {!it.time && !it.done && it.day < todayKey && <span className="sched-badge sched-past">逾期</span>}
                {it.repeat !== 'none' && <span className="sched-repeat">{repeatLabel(it.repeat, it.day)}</span>}
                {editingSchedId === it.id ? (
                  <input
                    className="todo-edit"
                    autoFocus
                    value={schedEditDraft}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setSchedEditDraft(e.target.value)}
                    onBlur={() => void commitSchedEdit()}
                    onKeyDown={(e) => {
                      // 拦住冒泡：岛根 onKeyDown 见到 Enter/空格会 toggle() 收起岛，
                      // 编辑框里回车提交会把整座岛收走（US-036 实测踩坑）
                      e.stopPropagation()
                      if (e.key === 'Enter') void commitSchedEdit()
                      if (e.key === 'Escape') {
                        e.stopPropagation() // Esc 另有「收起岛」的全局监听，编辑框内 Esc 只取消编辑
                        setEditingSchedId(null)
                      }
                    }}
                  />
                ) : (
                  <span
                    className="todo-text"
                    title="双击编辑"
                    onDoubleClick={() => startSchedEdit(it)}
                  >
                    {it.text}
                  </span>
                )}
                <button
                  type="button"
                  className="todo-del"
                  title="删除"
                  aria-label={`删除日程 ${it.text}`}
                  onClick={() => remove(it.id)}
                >
                  ×
                </button>
              </li>
            ))}
            {todoSorted.map((t) => (
              <li key={`t${t.id}`} className={`todo-item ${t.done ? 'done' : ''}`}>
                <button
                  type="button"
                  className={`todo-check ${t.done ? 'checked' : ''}`}
                  title={t.done ? '标记为未完成' : '标记为已完成'}
                  aria-label={t.done ? `标记待办 ${t.text} 为未完成` : `标记待办 ${t.text} 为已完成`}
                  onClick={() => void toggleTodo(t.id)}
                >
                  {t.done ? <IcoCheck /> : ''}
                </button>
                <span className="sched-badge sched-badge-todo">待办</span>
                <span className="todo-text">{t.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/**
 * 音乐页（SPEC-music-page / US-031）：显示系统正在播放什么 + 播放/上一首/下一首控制。
 *
 * 数据来源是 Windows SMTC（系统媒体传输控制），不是任何一家播放器的私有接口，
 * 所以 PotPlayer、网易云、浏览器里的视频都能用同一套。
 *
 * 两个刻意的设计：
 * 1. 进度条**不**每秒重挂：主进程按整秒比较后才广播，界面收到 position 直接改
 *    transform: scaleX，靠 CSS transition 补成连续前进，避免一跳一跳。
 * 2. 播放中才本地插值：主进程每秒给一个采样点，两次采样之间界面自己的
 *    setInterval 把进度往前推，暂停时立刻停——这样即使主进程慢一拍，进度条也是顺的。
 */
function fmtDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00'
  const s = Math.floor(sec % 60)
  const m = Math.floor(sec / 60) % 60
  const h = Math.floor(sec / 3600)
  const mmss = `${m}:${String(s).padStart(2, '0')}`
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : mmss
}

/**
 * 播放进度钟（放在模块级，不在组件里）。
 *
 * 用户 m06607「音乐已经播了一半了，然后我每次点到歌曲页面，进度条都会重新开始，字幕也是」：
 * 进度原来存在 MusicPanel 的 state 里，而切走页面时 MusicPanel 会被整块卸载
 * （App 里是 `page === 4 ? <MusicPanel /> : <别的页>`），state 跟着没了，
 * 再切回来就从 0 重新数——进度条归零、歌词也跟着回到第一句。
 *
 * 现在把「这首歌从哪一刻、从第几秒开始算」放在模块级：页面切来切去都不丢，
 * 用墙钟（Date.now）算当前位置，离开音乐页那段时间的流逝也照样算进去。
 * 订阅也常驻在这里，所以人不在音乐页时暂停/继续也能记准。
 */
interface ProgressClock {
  /** 这首歌的身份（歌名|歌手），变了就是要重新从头算 */
  key: string
  /** 这一段「开始算」的墙钟时刻 */
  startAt: number
  /** 这一段开始时的位置（秒） */
  startPos: number
  /** 当前是不是在放 */
  playing: boolean
}
const progressClock: ProgressClock = { key: '', startAt: 0, startPos: 0, playing: false }
let clockWatcherInstalled = false

/**
 * 「点进度条」期间抑制 blur 收起的时间戳（用户 m02806「我一点进度条，岛就会缩起来」）。
 *
 * 为什么会有 blur：播放器不报进度时，跳转靠点它自己窗口里的进度条，而真实鼠标事件
 * 只对前台窗口有效，所以桥接必须先把它顶到前台（`BringKeyless`）。前台一换，岛就
 * 失焦 → 主进程发 `island:window-blur` → 渲染层立刻 `setExpanded(false)`。
 * 用户看到的就是「点一下进度条，岛自己缩起来」——他根本没想收起岛。
 *
 * 放模块级而不是 `useRef`：点进度条的 `MusicPanel` 和收岛逻辑的 `App` 是两个组件，
 * 各自 `useRef` 互不可见；这不是渲染状态，放进 state 还会白刷一帧。
 * 只在这段时间内忽略 blur，不做全局豁免：超时后点桌面照样正常收起。
 */
let blurSuppressUntil = 0

function clockKeyOf(m: MusicState): string {
  return `${m.title}|${m.artist}`
}

/** 此刻这首歌放到第几秒（暂停就停在冻结值） */
function clockNow(): number {
  if (!progressClock.playing) return progressClock.startPos
  return progressClock.startPos + (Date.now() - progressClock.startAt) / 1000
}

/**
 * 把进度钟强行拨到某一秒（用户 m07228）。
 *
 * 什么时候用：播放器不报时长、但我们能从它自己窗口的进度条里读到「已播比例」时。
 * 那个比例乘上总时长就是它的**真实位置**，比墙钟自己数准得多（用户手动在播放器里
 * 拖一下进度条，墙钟就会一直偏着）。读到就掰回来，之后继续按墙钟平滑往前走，
 * 不至于让进度条每 2 秒一格一格地跳。
 *
 * 以前这里被用来「假装 seek 成功了」（点岛上进度条 → 界面跳、音乐不动），那是错的，
 * 用户 m06991 抓到过；现在只在**真的读到播放器位置**时掰，点完也真的会去点它的进度条。
 */
function clockAnchor(pos: number, playing: boolean): void {
  progressClock.startPos = Math.max(0, pos)
  progressClock.startAt = Date.now()
  progressClock.playing = playing
}

/**
 * 用一份播放器快照校准/推进进度钟。
 *
 * 两种播放器分开对待：
 * - 会报时间轴的（汽水音乐等 duration>0）：直接拿它给的 position 当基准，最可信；
 * - 不报时间轴的（网易云 duration=0）：只能按墙钟自己数，歌变了归零，
 *   暂停时把当前值冻结（stopPos），继续播放时从冻结值往后数。
 */
function clockSync(m: MusicState): void {
  if (!m.active) {
    progressClock.key = ''
    progressClock.startAt = Date.now()
    progressClock.startPos = 0
    progressClock.playing = false
    return
  }
  const key = clockKeyOf(m)
  if (m.duration > 0) {
    // 播放器自己报位置：以它为准，顺手让钟跟着对齐（切页回来能立刻接上）
    progressClock.key = key
    progressClock.startAt = Date.now()
    progressClock.startPos = Math.max(0, m.position)
    progressClock.playing = m.playing
    return
  }
  if (progressClock.key !== key) {
    // 换歌（或第一次见到这首）：从头开始
    progressClock.key = key
    progressClock.startAt = Date.now()
    progressClock.startPos = 0
    progressClock.playing = m.playing
    return
  }
  if (progressClock.playing === m.playing) return
  // 播放状态变了：先把「此刻到第几秒」固化下来，再从这一秒继续/停住
  const frozen = clockNow()
  progressClock.startAt = Date.now()
  progressClock.startPos = frozen
  progressClock.playing = m.playing
}

/** 常驻订阅：不管当前在哪一页，进度钟都跟着播放器走 */
function ensureClockWatcher(): void {
  if (clockWatcherInstalled) return
  clockWatcherInstalled = true
  const api = window.island
  if (!api) return
  const apply = (m: MusicState): void => {
    clockSync(m)
  }
  void api.musicGet().then(apply)
  api.onMusicState(apply)
}

/** 音源显示名：桥接回来的名字优先；锁定目标没在列表里时用它兜底 */
const MUSIC_SOURCE_NAMES: Record<string, string> = {
  cloudmusic: '网易云音乐',
  qqmusic: 'QQ 音乐',
  kugou: '酷狗音乐',
  kuwo: '酷我音乐',
  spotify: 'Spotify',
  potplayermini64: 'PotPlayer',
  potplayermini: 'PotPlayer',
  // 汽水音乐：进程 SodaMusic.exe，SMTC 的 AUMID 是中文「汽水音乐」
  '汽水音乐': '汽水音乐',
  sodamusic: '汽水音乐'
}

function musicSourceLabel(exe: string): string {
  const n = exe.replace(/\.exe$/i, '').toLowerCase()
  return MUSIC_SOURCE_NAMES[n] ?? (n || '未知应用')
}

/** 进程名归一（与主进程/桥接同规则），只用于比较 */
function musicExeKey(exe: string): string {
  return exe.replace(/\.exe$/i, '').toLowerCase()
}

/**
 * 音乐页「音源」胶囊 + 选择器（SPEC-music-source-picker，方案 A）。
 *
 * 为什么放在头部第一行右侧：音乐页该位置原本是空的，不挤占播放控件；点开浮层右对齐，
 * 盖住面板内容而不是把页面撑开。组件只在音乐页渲染（切页/收起即卸载，浮层跟着关闭），
 * 自己订阅 music 状态，避免把 App 全局换成「任何页面都跟着音乐秒级重渲染」。
 */
function MusicSourceChip(): React.JSX.Element {
  const [music, setMusic] = useState<MusicState | null>(null)
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    let alive = true
    void window.island.musicGet().then((s) => {
      if (alive) setMusic(s)
    })
    const off = window.island.onMusicState((s) => setMusic(s))
    return () => {
      alive = false
      off()
    }
  }, [])

  // 关闭时机：点击浮层外 / Esc。切页与收起由卸载天然覆盖。
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const pin = music?.pinnedExe ?? ''
  const missing = music?.pinnedMissing === true
  const sources = useMemo(() => music?.sources ?? [], [music?.sources])

  const nameOf = (exe: string): string =>
    sources.find((s) => musicExeKey(s.exe) === musicExeKey(exe))?.name ?? musicSourceLabel(exe)

  const currentName =
    pin !== ''
      ? nameOf(pin)
      : music?.app
        ? nameOf(music.app)
        : '自动'

  // 列表：锁定的排最前，其余在播的排暂停前面（同等条件保持桥接给的顺序）
  const rows = useMemo(() => {
    const list = [...sources]
    list.sort((a, b) => {
      const aPin = pin !== '' && musicExeKey(a.exe) === pin
      const bPin = pin !== '' && musicExeKey(b.exe) === pin
      if (aPin !== bPin) return aPin ? -1 : 1
      if (a.playing !== b.playing) return a.playing ? -1 : 1
      return 0
    })
    return list
  }, [sources, pin])
  const pinInList = pin !== '' && rows.some((s) => musicExeKey(s.exe) === pin)

  const pick = (exe: string | null): void => {
    setOpen(false)
    void window.island.musicSetSource(exe)
  }

  return (
    // stopPropagation：面板里点一下会触发岛「点击收起/展开」的手势，这里必须拦住
    <span
      className={`music-src ${open ? 'open' : ''}`}
      ref={boxRef}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="music-src-chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        title="音乐页跟着哪个播放器显示；可锁定，也可恢复自动"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="music-src-text">
          音源 · {currentName}
          {pin !== '' && missing ? '（未运行）' : ''}
        </span>
        {pin !== '' && (
          <span className="fluent-ico music-src-lock" aria-hidden="true">
            &#xE72E;
          </span>
        )}
        <span className="music-src-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div className="music-src-pop" role="listbox" aria-label="音源">
          <button
            type="button"
            role="option"
            aria-selected={pin === ''}
            className={`music-src-item ${pin === '' ? 'current' : ''}`}
            onClick={() => pick(null)}
          >
            <span className="music-src-name">自动（跟随播放）</span>
            <span className="music-src-tag">{pin === '' ? '✓' : '推荐'}</span>
          </button>
          {rows.map((s) => {
            const isCurrent = pin !== '' && musicExeKey(s.exe) === pin
            return (
              <button
                key={s.exe}
                type="button"
                role="option"
                aria-selected={isCurrent}
                className={`music-src-item ${isCurrent ? 'current' : ''} ${s.playing ? '' : 'idle'}`}
                onClick={() => pick(s.exe)}
              >
                <span className="music-src-name">{s.name}</span>
                <span className="music-src-tag">
                  {s.playing ? '● 在播' : '暂停'}
                  {isCurrent ? ' ✓' : ''}
                </span>
              </button>
            )
          })}
          {pin !== '' && !pinInList && (
            <div className="music-src-item current idle" role="option" aria-selected>
              <span className="music-src-name">{musicSourceLabel(pin)}</span>
              <span className="music-src-tag">未运行 ✓</span>
            </div>
          )}
          {rows.length === 0 && pin === '' && (
            <div className="music-src-empty">没有检测到其它播放器</div>
          )}
          <div className="music-src-hint">选中后固定显示，选「自动」恢复跟随</div>
        </div>
      )}
    </span>
  )
}

/**
 * 超宽文本的往返滚动（SPEC-lyric-marquee-view-transition）。
 *
 * 歌词常有整句比歌词栏宽，省略号直接把后半句吃掉。这里量一下「内容宽 − 容器宽」，
 * 超宽才挂 `mq-overflow` 并把位移/时长写成 CSS 变量；是否真的滚由 CSS 决定
 * （歌词当前句、悬停行、收起态歌词条才播放），不超宽的行完全静止。
 *
 * 只 transform 内容层、不碰布局，滚动期间没有逐帧 reflow。
 */
function MarqueeText({
  text,
  className
}: {
  text: string
  className?: string
}): React.JSX.Element {
  const wrapRef = useRef<HTMLSpanElement | null>(null)
  const innerRef = useRef<HTMLSpanElement | null>(null)
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const inner = innerRef.current
    if (!wrap || !inner) return
    const measure = (): void => {
      const shift = Math.ceil(inner.scrollWidth - wrap.clientWidth)
      if (shift > 2) {
        // 26 布局 px/s：中文歌词约 1.5 秒滚过一个字宽，够慢能跟着唱；
        // 单程夹在 4~18 秒，超长句也不会滚得没完没了。
        const dur = Math.min(18, Math.max(4, shift / 26))
        wrap.style.setProperty('--mq-shift', `-${shift}px`)
        wrap.style.setProperty('--mq-dur', `${dur.toFixed(1)}s`)
        wrap.classList.add('mq-overflow')
      } else {
        wrap.classList.remove('mq-overflow')
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(wrap)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [text])
  // 传入的类名放前面：e2e 与样式都以 className.split(' ')[0] 认元素（见 L2d）
  return (
    <span ref={wrapRef} className={className ? `${className} mq` : 'mq'}>
      <span ref={innerRef} className="mq-inner">
        {text}
      </span>
    </span>
  )
}

function MusicPanel({
  onLyricOpenChange,
  desktopLyricEnabled = true
}: {
  /** 歌词面板开合上报（SPEC-music-lyric-pin）：开着时岛不按下鼠标离开定时收起 */
  onLyricOpenChange?: (open: boolean) => void
  /** 「词」第二下是否召唤桌面歌词（SPEC-desktop-lyric-setting），设置页可关 */
  desktopLyricEnabled?: boolean
}): React.JSX.Element {
  const [music, setMusic] = useState<MusicState | null>(null)
  // 本地插值出来的播放位置（秒）：两次主进程采样之间自己往前走，暂停时冻结
  const [live, setLive] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  // 拖进度条 / 拖音量时，本地值先跟上，等下一次 poll 回来再对齐真实值
  // seeking 用于挂 .dragging 类（关掉位移动画）与停掉本地每秒插值；
  // effect 里要立刻读到最新拖动状态，故另用同步的 seekingRef
  const [seeking, setSeeking] = useState(false)
  const [volLocal, setVolLocal] = useState<number | null>(null)
  const barRef = useRef<HTMLDivElement | null>(null)
  const seekingRef = useRef(false)
  // 松手后的「防回缩」保护：记下拖动目标、时间与当时的歌名，在播放器把 Position
  // 跳到目标前忽略 seek 生效前的旧快照（否则条子先缩回拖动前的位置、再滑到目标）
  const seekGuardRef = useRef<{ target: number; at: number; title: string } | null>(null)
  // 音量滑块拖动时会连发 onChange，用 120ms 防抖只把最后一个值发去主进程；
  // 不走 ctl 的 busy 锁（那是给「点一下按钮」防连点用的，会把拖动中的事件全吃掉）
  const volTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const volPending = useRef<number | null>(null)
  // 封面 data URL 万一解码失败，记下「哪一个封面坏了」，只回落到音符占位；
  // 换歌拿到新 data URL 时这个旧值不相等，会自然再试一次图片。
  const [coverFailedFor, setCoverFailedFor] = useState<string | null>(null)
  // 音量竖直滑块是否弹出：平时只留喇叭按钮，点一下展开、再点收起（用户 m02462 定义「点声标才显现」；
  // m02917 纠正回竖直，保留「平时隐形、点喇叭显现」这条交互）
  const [volOpen, setVolOpen] = useState(false)
  // 用户 m04356「就是喇叭这个拉条，我想我点别的地方它也可以隐藏，而不是每次都要去点那个喇叭」：
  // 音量条的容器，用来判断一次点击是不是落在条内。点条内不算「别的地方」，
  // 否则拖滑块的第一下就会把条收掉
  const volBoxRef = useRef<HTMLDivElement>(null)
  // 歌词页是否展开（用户 m03579「当我点击歌词这个ui的时候，就会跳出右边的歌词页，不然则消失，不显示」）。
  // 点「词」开、再点一次关；面板右上角 × 也能关。默认关＝「不然则消失，不显示」。
  const [lyricOpen, setLyricOpen] = useState(false)
  // 桌面歌词切换中（第二次点「词」要走一趟 CDP，防连点）
  const [desktopBusy, setDesktopBusy] = useState(false)
  // 桌面歌词状态以网易云页面为准（music.desktopLyric，每秒轮询带回）。
  // 没有后台控制（CDP）时这项恒为 null，按钮降级成纯面板开合。
  // 设置里关掉第二态后，按钮回到「纯面板开合」：既不发请求，也不因网易云那边开着而高亮
  // （SPEC-desktop-lyric-setting：岛不擅自关用户已经开着的桌面歌词）。
  const desktopLyricOn = desktopLyricEnabled && music?.desktopLyric === true
  const canDesktopLyric = desktopLyricEnabled && music?.neteaseCdp === true
  /**
   * 「词」按钮三态循环（SPEC-music-desktop-lyric，用户 2026-11-18）：
   * 关 → 岛内歌词面板 → 关面板 + 开网易云桌面歌词 → 关桌面歌词。
   * 没有 CDP 时第三态不存在，退回原来的「开/关面板」。
   */
  const onWordClick = (): void => {
    if (desktopBusy) return
    if (lyricOpen) {
      // 同步上报（不等下面的 effect）：App 要在同一次提交里关掉尺寸过渡、量最终尺寸，
      // 否则岛先变大/变小、窗口 80ms 后才跟上，右侧与底部会被裁（2026-11-28 实测 147×50px）。
      onLyricOpenChange?.(false)
      setLyricOpen(false)
      if (canDesktopLyric) {
        setDesktopBusy(true)
        void window.island
          .musicDesktopLyric(true)
          .catch(() => null)
          .finally(() => setDesktopBusy(false))
      }
      return
    }
    if (desktopLyricOn) {
      setDesktopBusy(true)
      void window.island
        .musicDesktopLyric(false)
        .catch(() => null)
        .finally(() => setDesktopBusy(false))
      return
    }
    onLyricOpenChange?.(true)
    setLyricOpen(true)
  }
  // 把开合状态（含 × 关闭、切页卸载）同步给 App：面板开着时岛不自动收起
  // （SPEC-music-lyric-pin，用户 2026-11-18「不动他过一会就自己缩回去」）。
  useEffect(() => {
    onLyricOpenChange?.(lyricOpen)
    return () => onLyricOpenChange?.(false)
  }, [lyricOpen, onLyricOpenChange])
  // 歌词（SPEC-music-lyric，用户 m04986「我们现在来开发歌词吧」+ m05013「可以按你的来」）：
  // null＝还没问；{ok:false,reason}＝问了但没拿到（照实显示原因，绝不编造）；{ok:true,lines}＝拿到带时间轴的行
  const [lyric, setLyric] = useState<LyricResult | null>(null)
  const [lyricLoading, setLyricLoading] = useState(false)
  // 记下这份歌词是给哪首歌的，避免换歌间隙把上一首的歌词闪到新歌上
  const lyricForRef = useRef('')
  const lyricScrollRef = useRef<HTMLDivElement | null>(null)
  const lyricActiveRef = useRef<HTMLDivElement | null>(null)
  /**
   * 播放位置的插值基准：这次快照给的 position + 收到它的高精度时刻。
   *
   * 用户 m05562「喝唱的对不齐」的根因就在这里：原来靠 `setInterval(1000)` 每秒给 live 加 1，
   * 可主进程 poll 回来的 position 并不是每秒准时更新（实测假会话 6.6 秒才跳一次），
   * 按整秒累加会让歌词相对人声越走越偏。改成「基准位置 + 真实流逝时间」外推，
   * 每次收到新快照就把基准重设一次，误差不会累积。
   */
  const liveBaseRef = useRef<{ pos: number; at: number } | null>(null)

  const sendVolume = useCallback((v: number) => {
    volPending.current = v
    if (volTimer.current !== null) clearTimeout(volTimer.current)
    volTimer.current = setTimeout(() => {
      volTimer.current = null
      if (volPending.current !== null) void window.island.musicControl({ cmd: 'volume', value: volPending.current }).catch(() => false)
      volPending.current = null
    }, 120)
  }, [])

  useEffect(() => () => {
    if (volTimer.current !== null) clearTimeout(volTimer.current)
  }, [])

  // 用户 m04356「我想我点别的地方它也可以隐藏，而不是每次都要去点那个喇叭」：
  // 音量条展开时，在 document 上挂一次捕获阶段的 pointerdown —— 落点不在喇叭/滑条那块就收起。
  // 用 pointerdown 而不是 click：点空白处、点其它按钮都能立刻收起，不必等一次完整点击；
  // 用捕获阶段：即使目标元素自己 stopPropagation 也照收。点条内不收起，否则拖滑块第一下就没了。
  useEffect(() => {
    if (!volOpen) return
    const onDown = (e: PointerEvent) => {
      const box = volBoxRef.current
      if (box && e.target instanceof Node && box.contains(e.target)) return
      setVolOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [volOpen])

  // 音量条拖不动（用户 m04432「现在直接拖动不了」）：
  // 根因是原生 input[type=range] 竖直方向只有 3px 可见轨道、命中宽度约 21px，
  // 往旁边偏 8px 就落到浮层背景上，而背景不接拖动 —— 手感就是「拖不动」。
  // 这里在滑块那一段盖一层透明热区接管拖动：按在任意位置都按 Y 位置换算音量并跟随移动，
  // 不再要求精确压在那 3px 轨道上（热区只盖滑块高度，不盖下方百分比数字，否则一碰就静音）。
  const volDragId = useRef<number | null>(null)
  const volInputRef = useRef<HTMLInputElement>(null)
  const volFromY = useCallback((clientY: number) => {
    const input = volInputRef.current
    if (!input) return
    const r = input.getBoundingClientRect()
    if (r.height <= 0) return
    // 竖直滑条用 writing-mode: vertical-lr + direction: rtl 渲染 ⇒ 顶部＝1、底部＝0
    const ratio = (r.bottom - clientY) / r.height
    const v = Math.min(1, Math.max(0, Math.round(ratio * 100) / 100))
    setVolLocal(v)
    sendVolume(v)
  }, [sendVolume])
  // 拖动一律由这层透明热区接管，不再依赖原生 input[type=range] 的竖直拖动：
  // 原生竖直滑条只有 3px 轨道可瞄，本机实测同一落点有时生效有时不生效；
  // 接管后「按在哪儿就从哪儿开始算」，整块区域都是有效热区（用户 m04432「现在直接拖动不了」）。
  const volDragStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    volDragId.current = e.pointerId
    // 先取值再捕获：setPointerCapture 极端情况下可能抛，抛了也不该影响这一次取值
    volFromY(e.clientY)
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* 指针已失效，忽略 */ }
  }, [volFromY])
  const volDragMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (volDragId.current !== e.pointerId) return
    volFromY(e.clientY)
  }, [volFromY])
  const volDragEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (volDragId.current !== e.pointerId) return
    volDragId.current = null
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* 指针已释放 */ }
  }, [])

  // 首帧先取一次快照（同时让主进程懒启动桥接），之后靠推送
  useEffect(() => {
    let alive = true
    // 告诉主进程「音乐页在用」：它据此给桥接子进程续期（SPEC-idle-cost-reclaim）。
    // 离开音乐页后不再续期，2 分钟没需求主进程就回收那个 116 MB 的常驻 PowerShell。
    window.island.musicDemand(true)
    void window.island.musicGet().then((s) => {
      if (alive) setMusic(s)
    })
    const off = window.island.onMusicState((s) => setMusic(s))
    return () => {
      alive = false
      window.island.musicDemand(false)
      off()
    }
  }, [])

  // 每次收到新快照就把插值重置到采样点。两点防「回缩」：
  // ①拖动中（seekingRef）完全不打断本地值；②松手后 seek 生效前，播放器还会连续回传
  //   拖动前的旧 position，若照单全收，条子会先缩回去、等 seek 生效再滑到目标。
  //   这段保护窗口内忽略旧快照，直到 position 跳到目标附近（=seek 生效）才恢复跟随。
  useEffect(() => {
    if (!music || seekingRef.current) return
    const guard = seekGuardRef.current
    if (guard) {
      if (music.title !== guard.title || Date.now() - guard.at > 2500) {
        // 换歌 / 超时（比如播放器拒绝 seek）→ 放弃保护，诚实跟随真实位置，不永久卡住
        seekGuardRef.current = null
      } else if (Math.abs(music.position - guard.target) > 2) {
        // 还没跳到目标：这条是 seek 生效前的旧快照，忽略，保持拖动目标值
        return
      } else {
        // 位置已到目标附近 = seek 生效，结束保护
        seekGuardRef.current = null
      }
    }
    setLive(music.position)
    // 记下「这个位置是什么时候知道的」，供下面的平滑外推用（用户 m05562）
    liveBaseRef.current = { pos: music.position, at: performance.now() }
  }, [music?.position, music?.title, music?.playing])

  // 主进程采样回来后清掉音量本地值，让滑块对齐当前应用音频会话的真实音量
  useEffect(() => {
    if (music) setVolLocal(null)
  }, [music?.volume])

  /**
   * 换歌就要换歌词（SPEC-music-lyric）。
   *
   * 用户 m06116「你用这个我怎么看播放时间」之后改成**一直查**，不再等歌词栏打开：
   * 网易云不报总时长，进度条要靠歌词库里那条记录的时长来算；只有歌词栏打开才查的话，
   * 关着歌词栏就永远是 `--:--`。每首歌只查一次（主进程有本地缓存，第二次直接命中文件），
   * 并把结果顺手用在歌词栏上，一举两得。
   * 查询键用「歌名+歌手+专辑+时长取整」，同一首歌反复开关歌词栏不会重复请求。
   */
  const lyricKey =
    music?.active && music.title
      ? `${music.title}|${music.artist}|${music.album}|${Math.round(music.duration)}`
      : ''
  useEffect(() => {
    if (!lyricKey) return
    if (lyricForRef.current === lyricKey && lyric) return
    lyricForRef.current = lyricKey
    let alive = true
    setLyricLoading(true)
    void window.island
      .lyricGet({
        title: music?.title ?? '',
        artist: music?.artist ?? '',
        album: music?.album ?? '',
        duration: music?.duration ?? 0
      })
      .then((r) => {
        if (!alive) return
        setLyric(r)
      })
      .catch(() => {
        if (!alive) return
        setLyric({
          ok: false,
          title: music?.title ?? '',
          artist: music?.artist ?? '',
          source: 'none',
          lines: [],
          reason: '查歌词时出错了，稍后再试'
        })
      })
      .finally(() => {
        if (alive) setLyricLoading(false)
      })
    return () => {
      alive = false
    }
  }, [lyricKey, lyric, music?.title, music?.artist, music?.album, music?.duration])

  /**
   * 播放器报的进度可不可信。
   *
   * 用户 m05794「我换了一个软件网易云，歌词进度条封面都直接卡住了」：
   * 实测网易云（cloudmusic.exe）只往系统媒体接口写 歌名/歌手/封面，时间轴永远是
   * `pos=0 / end=0 / lastUpd=1601-01-01 / canSeek=false`（连采 30 次不变）。
   *
   * 用户 m06116「--:-- 你用这个我怎么看播放时间」：上一版在这里直接显示两个横杠，
   * 那是逃避。改成自己算：歌词库那条记录带着这首歌的准确总时长（`lyric.duration`），
   * 拿它当分母，位置从「开始播放那一刻」起按真实时间累加，暂停就不动、换歌就归零。
   * 算不出来（连总时长都没有）才退回横杠。
   */
  const playerNoTimeline = music?.active === true && music.duration <= 0
  /** 歌词库给的总时长，用来补播放器不报的那一份 */
  const lyricDuration = lyric?.duration && lyric.duration > 0 ? lyric.duration : 0
  /**
   * 实际用来算进度的总时长：优先用播放器自己报的（最可信），
   * 播放器不报就用歌词库那条的时长（网易云场景）。
   */
  const totalDur = music && music.duration > 0 ? music.duration : lyricDuration
  /**
   * 播放位置的心跳。
   *
   * 用户 m06607「我每次点到歌曲页面，进度条都会重新开始，字幕也是」：
   * 走的是模块级的 progressClock（见文件上部），本组件只负责每 250ms 读一次、触发重渲染。
   * 组件卸载不丢时钟，切走再切回来能接上原来那一秒，歌词也停在同一句。
   */
  const [, setClockTick] = useState(0)
  useEffect(() => {
    ensureClockWatcher()
    const id = window.setInterval(() => setClockTick((n) => (n + 1) % 1000000), 250)
    return () => window.clearInterval(id)
  }, [])
  /** 真正显示在进度条/时间上的位置：播放器报就用它的（live），不报就用墙上时钟自己数 */
  const shownPos = playerNoTimeline ? clockNow() : live
  /** 连总时长都算不出来时，才诚实显示横杠（此时确实无法给出任何时间） */
  const noTimeline = playerNoTimeline && totalDur <= 0
  /**
   * 播放器压根不报进度、但我们能从它自己窗口的进度条里读到已播比例（`barOk`）。
   *
   * 用户 m07228「做不到也要做」：网易云实现了 SMTC 的歌名/歌手/封面，却把进度藏起来
   * （`IsPlaybackPositionEnabled=False`、`Position/EndTime` 恒 0），SMTC 的 seek 也只会
   * 返回 true 而什么都不做。但它自己的窗口底部有一条进度条，已播段有颜色、未播段是灰的，
   * 用 `PrintWindow` 离屏读像素就能算出真实比例，**点它也真的会让网易云跳**
   * （实测目标 0.70→0.694、0.20→0.194、0.45→0.444，误差 <0.01）。
   * 所以这类播放器照样允许拖进度条，只是走 `barseek`（点它窗口里的条）而不是 SMTC seek。
   */
  const barClickable = playerNoTimeline && music?.barOk === true && totalDur > 0

  /**
   * 用播放器窗口进度条读回的真实位置校准自算的墙钟。
   *
   * 为什么需要：墙钟从「开始播放那一刻」自己数，用户要是在网易云里手动拖一下进度条，
   * 墙钟就会一直偏着（差的秒数不会自己回来）。桥接每 2 秒读一次真实比例，
   * 乘上总时长就是真实位置；**只在偏差超过 1.5 秒时才掰**，否则每 2 秒硬掰一次会让
   * 进度条一格格地跳，反而难看（桥接那边有 2 秒缓存，读到的值本来就滞后）。
   */
  useEffect(() => {
    if (!playerNoTimeline || !music?.barOk) return
    if (totalDur <= 0) return
    const b = Number(music.barPct)
    if (!Number.isFinite(b) || b < 0) return
    const target = Math.min(totalDur, Math.max(0, b * totalDur))
    if (Math.abs(clockNow() - target) > 1.5) clockAnchor(target, music.playing === true)
  }, [playerNoTimeline, music?.barOk, music?.barPct, music?.playing, totalDur])

  // 当前该高亮第几句：取「开始时间 ≤ 当前播放位置」的最后一行。没拿到歌词就是 -1
  const lyricLines = lyric?.ok && lyric.lines.length > 0 ? lyric.lines : []
  /**
   * 用户 m06418「歌词依旧没反应」：实测《戒烟》第一句在 20.97 秒，前 21 秒全是前奏——
   * 本来就一句都不该亮。但「一片灰、没一个亮」在用户眼里就是坏了。
   * 所以前奏期给两个明确信号：①第一句单独提亮一档（.music-lyric-row.next）；
   * ②歌词栏底部一行「前奏中 · 还有 N 秒开唱」。
   * preludeLeft 只在「有歌词、还没到第一句」时有值，其余为 0。
   */
  const lyricActive = useMemo(() => {
    if (lyricLines.length === 0) return -1
    let idx = -1
    for (let i = 0; i < lyricLines.length; i += 1) {
      if (lyricLines[i].time <= shownPos + 0.15) idx = i
      else break
    }
    return idx
  }, [lyricLines, shownPos])
  const preludeLeft =
    lyricLines.length > 0 && lyricActive === -1 ? Math.max(0, lyricLines[0].time - shownPos) : 0

  /**
   * 让当前那句始终停在歌词栏正中：每句平均约 20~30 布局 px 高，
   * 用 scrollTop = 行顶 − 容器一半 + 行高一半 让它居中，行为 smooth。
   * 不用 scrollIntoView —— 那会把外层岛一起滚。
   *
   * 用户 m05419「一条一条出来，不是 txt 这样揉成一团」之后歌词区变高了，
   * 靠 scrollTop 计算在容器尺寸刚变（开合歌词栏 / 岛展开收起）时用的是旧 clientHeight，
   * 结果当前行跑到框外。改成「先量容器和行的实际矩形，按差值补一次」，
   * 并且首帧/尺寸变化时用 auto（立即到位），之后切句仍走 smooth。
   */
  useEffect(() => {
    const box = lyricScrollRef.current
    const row = lyricActiveRef.current
    if (!box) return
    /**
     * 用户 m05562「歌词播放没有中心感，在上面播放，完全看不到」：
     * 歌开头的几句没有足够的上方内容可滚，scrollTop 顶到 0 就停住，当前行只能贴框顶
     * （实测 offset 只有 −34.3，还被上方 14px 渐隐吃掉）。给滚动区上下各垫「半框高 − 半行高」，
     * 第一句和最后一句也能滚到正中。行高用 ×1.35 兜住当前行放大到 15px 后的占位。
     */
    const shortH = box.clientHeight
    const rowH = (row ?? box.querySelector('.music-lyric-row'))?.getBoundingClientRect().height ?? 0
    if (shortH > 0 && rowH > 0) {
      const pad = Math.max(0, Math.round((shortH - rowH) / 2))
      box.style.setProperty('--lyric-pad', `${pad}px`)
    }
    if (!row) return
    /**
     * 按实际矩形把当前行推到正中。做两遍：第一遍滚过去之后，
     * 当前行字号变化（12→15）会让各行高度重新排布，位置会偏半行，
     * 第二遍按实测差值补正。差值 <2px 就不动了，避免抖动。
     */
    const align = (smooth: boolean): void => {
      for (let pass = 0; pass < 2; pass += 1) {
        const boxRect = box.getBoundingClientRect()
        const rowRect = row.getBoundingClientRect()
        if (boxRect.height <= 0 || rowRect.height <= 0) return
        const delta = rowRect.top + rowRect.height / 2 - (boxRect.top + boxRect.height / 2)
        if (Math.abs(delta) < 2) return
        box.scrollTo({ top: Math.max(0, box.scrollTop + delta), behavior: smooth ? 'smooth' : 'auto' })
        smooth = false
      }
    }
    align(false)
    const raf = requestAnimationFrame(() => align(false))
    return () => cancelAnimationFrame(raf)
  }, [lyricActive, lyricLines.length])

  // 歌词栏开合 / 尺寸变化时重新把当前句摆到中间（此时刚 display:flex，高度是新的）
  useEffect(() => {
    if (!lyricOpen) return
    const box = lyricScrollRef.current
    if (!box) return
    const align = (): void => {
      const row = lyricActiveRef.current
      if (!row) return
      const boxRect = box.getBoundingClientRect()
      const rowRect = row.getBoundingClientRect()
      if (boxRect.height <= 0 || rowRect.height <= 0) return
      const delta = rowRect.top + rowRect.height / 2 - (boxRect.top + boxRect.height / 2)
      if (Math.abs(delta) < 2) return
      box.scrollTo({ top: Math.max(0, box.scrollTop + delta), behavior: 'auto' })
    }
    const pad = (): void => {
      const row = lyricActiveRef.current
      const h = box.clientHeight
      const rowH = (row ?? box.querySelector('.music-lyric-row'))?.getBoundingClientRect().height ?? 0
      if (h > 0 && rowH > 0) box.style.setProperty('--lyric-pad', `${Math.max(0, Math.round((h - rowH) / 2))}px`)
    }
    pad()
    const raf = requestAnimationFrame(() => {
      pad()
      align()
    })
    const timer = setTimeout(() => {
      pad()
      align()
    }, 260)
    const timer2 = setTimeout(() => {
      pad()
      align()
    }, 700)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(timer)
      clearTimeout(timer2)
    }
  }, [lyricOpen])

  // 播放中把本地位置平滑往前推。到总时长就停在末尾（不越界），暂停/空态不动。
  // seek 生效前的保护窗口内不推进，避免本地值在「拖动目标」和「旧位置」之间来回漂。
  //
  // 用户 m05562「唱的对不齐」：原来按整秒 +1 累加，可主进程快照并不准时（实测假会话 6.6 秒
  // 才跳一次），按整秒推就会与真实播放越走越远。改成「基准位置 + 真实流逝时间」外推，
  // 每次新快照都会重设基准，所以误差不累积；250ms 一帧让高亮切行更准。
  useEffect(() => {
    if (!music || !music.active || !music.playing || seeking) return
    // 用户 m05794：网易云（cloudmusic.exe）通过系统媒体接口根本不报时间轴
    // （实测连采 30 次 pos=0 / end=0 / lastUpd=1601-01-01 / canSeek=false）。
    // 总时长 0 时没有可信基准，硬外推只会让数字自己往上跑，干脆不推。
    if (music.duration <= 0) return
    const id = setInterval(() => {
      if (seekGuardRef.current) return
      const base = liveBaseRef.current
      // 外推最多超前最近一次快照 0.9 秒：主进程已经从桥接层按 LastUpdatedTime 补过位置，
      // 这里再夹一层是为了两次快照之间平滑，不是用来追延迟的（用户要的是对齐，不是抢跑）
      const next = base ? base.pos + Math.min((performance.now() - base.at) / 1000, 0.9) : null
      if (next === null) return
      setLive((v) => {
        // 外推值比本地值落后超过 1.5 秒就当基准过期，保住本地值往前（防倒退跳帧）
        const target = next > v - 1.5 ? next : v
        return music.duration > 0 ? Math.min(target, music.duration) : target
      })
    }, 250)
    return () => clearInterval(id)
  }, [music?.active, music?.playing, music?.duration, music, seeking])

  const ctl = useCallback(
    (cmd: MusicCommand) => {
      if (busy) return
      const key = typeof cmd === 'string' ? cmd : cmd.cmd
      // 拖/点进度条不锁整页控件。busy 的用途是「防连点把播放器按懵」，
      // 而 seek 本身幂等（后一次覆盖前一次）；以前这里一并 setBusy，导致每次点进度条
      // 三个按钮都会 disabled 300ms、透明度掉到 0.45，看起来像「闪一下消失」。
      if (key === 'seek' || key === 'barseek') {
        void window.island.musicControl(cmd).catch(() => false)
        return
      }
      setBusy(key)
      void window.island
        .musicControl(cmd)
        .catch(() => false)
        .finally(() => {
          // 给播放器 300ms 反应时间再解锁，防连点把播放器按懵
          setTimeout(() => setBusy(null), 300)
        })
    },
    [busy]
  )

  const active = music?.active === true
  const pct =
    totalDur > 0 ? Math.min(1, Math.max(0, (noTimeline ? 0 : shownPos) / totalDur)) : 0
  // 参考图（用户 m02652）进度行右端是「负数剩余时间」，如 -04:03
  const remain = Math.max(0, totalDur - (noTimeline ? 0 : shownPos))

  /** 把鼠标横坐标换算成秒数（点在进度条热区任意位置都成立） */
  const secAt = (clientX: number): number => {
    const el = barRef.current
    if (!el || totalDur <= 0) return 0
    const r = el.getBoundingClientRect()
    if (r.width <= 0) return 0
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
    return ratio * totalDur
  }

  /** 同一个横坐标的「比例」形式：窗口点击通道要的是比例不是秒（见 barseek 的注释） */
  const ratioAt = (clientX: number): number => {
    const el = barRef.current
    if (!el) return 0
    const r = el.getBoundingClientRect()
    if (r.width <= 0) return 0
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width))
  }

  /**
   * 能不能点进度条。
   *
   * 用户 m06607「进度条我也点不了」时的第一版修法是「只要算得出总时长就允许点，
   * 点完先把我们自己的钟挪过去，界面立刻有反应」——这是错的，用户 m06991
   * 「我点击音乐条音乐不会跟着音乐条同步，现在只是字幕同步了而已」抓到要害：
   * 网易云根本不接受跳转（实测见下），把钟挪过去只会让界面和音乐彻底脱节。
   *
   * 网易云为什么不能跳（2026-11-16 实测，`.tmp/word/ne-seek-proof.ps1`）：
   *   - 它的 SMTC 会话 `IsPlaybackPositionEnabled = False`，`Position/EndTime` 恒为 0，
   *     `LastUpdatedTime` 是 1601-01-01（DateTimeOffset 默认值）；
   *   - `TryChangePlaybackPositionAsync` 返回 True（谎报成功），但位置一点不动；
   *     用 9999 秒（远超曲末）试探，若真被接受必然夹到结尾并播完，实测连播放状态都不变。
   *   对照组汽水音乐：`IsPlaybackPositionEnabled = True`，seek 到 102.5 秒后位置真的变成 102.5。
   *
   * 所以门槛回到「播放器自己报时间轴才允许跳」：能跳就跳真的，不能跳就不给点，
   * 并且用 title 说清原因，而不是演一个假的跳转。
   *
   * 用户 m07228「从第一性原理出发，做不到也要做」之后补上的例外：
   * 播放器不报时间轴、但**能从它窗口里读到并在它的进度条上点**的（`barClickable`），
   * 照样允许拖——点击会真的发到它自己的进度条上，网易云会真的跳。这不是变通，
   * 这是另一条真实的通道（Now Playing 等同类工具也是这么处理这类播放器的）。
   */
  const canSeekNow = ((!playerNoTimeline && totalDur > 0) || barClickable) && !busy

  /**
   * 跳到某一秒。拖进度条松手与「点歌词行」共用这一条通道。
   *
   * ratio 可选：拖进度条时用鼠标落点算出的比例（比秒更贴近播放器的真实长度），
   * 点歌词行时只有时间戳，就按 totalDur 换算。
   */
  const jumpToSec = (sec: number, ratio?: number): void => {
    if (!canSeekNow || totalDur <= 0) return
    const target = Math.min(totalDur, Math.max(0, sec))
    const r = ratio ?? Math.min(1, Math.max(0, target / totalDur))
    // 松手后先进入保护窗口：期间忽略播放器回传的旧 position，条子不回缩；
    // 收到跳到目标附近的快照（或换歌 / 2.5s 超时）再恢复跟随真实位置
    seekGuardRef.current = { target, at: Date.now(), title: music?.title ?? '' }
    if (barClickable) {
      // 播放器不报进度：把钟先拨到目标秒，让进度条/歌词立刻跟手；
      // 紧接着真的去点它窗口里的进度条（点完它是真的会跳的，`music:state` 回来还会再校准）
      clockAnchor(target, music?.playing === true)
      // 这一下会让桥接把播放器顶到前台，岛紧接着就会失焦。先挂个抑制窗口，
      // 否则用户「点一下进度条」的观感就是「岛自己缩起来了」（用户 m02806）。
      blurSuppressUntil = Date.now() + 2500
      ctl({ cmd: 'barseek', value: Math.round(r * 1000) / 1000 })
    } else {
      ctl({ cmd: 'seek', value: Math.round(target * 10) / 10 })
    }
  }

  const onSeekPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!canSeekNow) return
    e.currentTarget.setPointerCapture(e.pointerId)
    seekingRef.current = true
    seekGuardRef.current = null
    setSeeking(true)
    setLive(secAt(e.clientX))
  }
  const onSeekPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!seekingRef.current) return
    setLive(secAt(e.clientX))
  }
  const onSeekPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!seekingRef.current) return
    const sec = secAt(e.clientX)
    const ratio = ratioAt(e.clientX)
    seekingRef.current = false
    setSeeking(false)
    setLive(sec)
    jumpToSec(sec, ratio)
  }

  const volume = volLocal ?? music?.volume ?? 0

  if (!active) {
    return (
      <div className="todo-panel">
        <div className="notify-empty">
          <div className="notify-empty-inner">
            <svg viewBox="0 0 24 24" className="notify-empty-icon" aria-hidden="true">
              <path
                d="M9 18V6.5l9-2v11"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="6.5" cy="18" r="2.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="15.5" cy="15.5" r="2.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            <span className="shelf-drop-hint">现在没有在放歌</span>
            <span className="notify-empty-sub">用任意播放器开始播放，这里就会显示</span>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={`todo-panel music-panel ${lyricOpen ? 'lyric-open' : ''}`}>
      {/* 网易云后台精确控制（用户 m0xxxx「必须把网易云显示出来才能控进度，那还不如不要」）：
          调试端口只能在网易云启动时打开，所以这里给一键重启入口。开启后进度/seek 直接
          操作它的页面，窗口最小化也有效，不再依赖抓像素和把窗口顶到前台。 */}
      {/* 档位为「关闭」时连这个入口都不给（SPEC-netease-cdp-mode）：用户明确不想让岛碰网易云 */}
      {/* 只在「音乐页正在跟网易云（或还没歌）」时才给网易云入口。
          用户 2026-11-19 反馈：网易云设为自动、暂停后放汽水，音乐页却弹「点此开启
          后台精确控制」——当时页面跟的是汽水，这条提示既打扰又让人以为设置没生效。 */}
      {music?.neteaseRunning === true &&
        !music.neteaseCdp &&
        music.neteaseCdpMode !== 'off' &&
        (music.pinnedExe === 'cloudmusic' ||
          (music.pinnedExe === '' && (music.app === '' || /cloudmusic/i.test(music.app)))) && (
        <button
          type="button"
          className={`music-cdp-tip ${music.neteaseCdpBusy ? 'busy' : ''}`}
          disabled={music.neteaseCdpBusy || busy === 'netease-enable'}
          onClick={() => ctl({ cmd: 'netease-enable' })}
          title="网易云的调试端口只能在启动时开启；会重启网易云一次，之后最小化、被遮挡都能拖动进度"
        >
          {music.neteaseCdpBusy
            ? '正在重启网易云开启后台控制…几秒后自动恢复播放'
            : '网易云：点此开启后台精确控制（重启一次，之后最小化也能拖进度）'}
        </button>
      )}
      {/* 参考图（用户 m03174「根据截图，把音乐页面的布局先做，宽幅不过可以拉长」，
          2026-11-16 用户 m03368 指出进度条不该横穿整页）：
          上下两块并排 —— 左栏＝封面+曲名/歌手 + 进度条 + 左右时间，整栏宽度即进度条宽度；
          中间一条竖分隔线；右栏＝歌词位，独占右侧、上下居中。
          歌词文本来自 SPEC-music-lyric（2026-11-16 用户 m04986 重新授权；11-15 否决的是
          `a474ed5` 那版 LRCLIB 双源实现），查不到时只放诚实占位「暂无歌词」+ 原因，绝不编造 */}
      <div className="music-main">
        <div className="music-side">
          <div className="music-id">
            {/* 真实封面：主进程从 SMTC Thumbnail 读出的 data URL；取不到或解码失败时回落音符占位 */}
            <div className={`music-cover ${music?.playing ? 'playing' : ''}`} aria-hidden="true">
              {music?.cover && coverFailedFor !== music.cover ? (
                <img
                  className="music-cover-img"
                  src={music.cover}
                  alt=""
                  onError={() => setCoverFailedFor(music.cover)}
                />
              ) : (
                <IcoMusic />
              )}
            </div>
            <div className="music-meta">
              <div className="music-title" title={music?.title || '未知曲目'}>
                {music?.title || '未知曲目'}
              </div>
              <div className="music-artist" title={music?.artist || music?.album || ''}>
                {music?.artist || music?.album || (music?.app ? music.app.replace(/\.exe$/i, '') : '—')}
              </div>
            </div>
          </div>

          {/* 进度条只占左栏宽度，不横穿整页（用户 m03368） */}
          <div className="music-progress" role="progressbar" aria-valuemin={0} aria-valuemax={Math.round(totalDur)} aria-valuenow={Math.round(shownPos)}>
            {/* 热区比 3px 的条子高，手指/鼠标才点得到。
                只有播放器真的报了时间轴（能跳）才给 seekable，否则点不动、悬停也不变手型，
                并用 title 说明是哪一种情况（用户 m06991：不许演假的跳转） */}
            <div
              className={`music-seek ${canSeekNow ? 'seekable' : ''} ${seeking ? 'dragging' : ''}`}
              ref={barRef}
              title={
                canSeekNow
                  ? barClickable
                    ? '点任意位置跳到那里（点它自己的进度条）'
                    : '点任意位置跳到那里'
                  : playerNoTimeline
                    ? '这个播放器不接受系统的跳转指令，也没法从它的窗口里读到进度条'
                    : '总时长未知，暂时不能跳'
              }
              onPointerDown={onSeekPointerDown}
              onPointerMove={onSeekPointerMove}
              onPointerUp={onSeekPointerUp}
            >
              <div className="music-bar">
                <div className="music-bar-fill" style={{ transform: `scaleX(${pct})` }} />
              </div>
            </div>
            <div className="music-times">
              {/* 只有在「播放器不报时长 + 歌词库也没给出时长」时才显示 --:--（此时确实算不出来）。
                  网易云那种情况用歌词库的总时长 + 自己累加位置，能正常显示时间（用户 m06116）。
                  e2e 的 U5 断言「右端是 -mm:ss」，正常播放器与补齐后的网易云都走下面那支，不受影响 */}
              {noTimeline ? (
                <>
                  <span className="music-time" title="这个播放器没向系统报告播放进度">
                    --:--
                  </span>
                  <span className="music-time" title="这个播放器没向系统报告播放进度">
                    --:--
                  </span>
                </>
              ) : (
                <>
                  <span className="music-time">{fmtDuration(shownPos)}</span>
                  <span className="music-time">-{fmtDuration(remain)}</span>
                </>
              )}
            </div>
          </div>
        </div>
        <span className="music-divider" aria-hidden="true" />
        {/* 右栏歌词位（SPEC-music-lyric）：主进程去 lrclib 查带时间轴的歌词，本地有缓存就秒出。
            三种状态都能照实说明：加载中 / 拿到歌词（跟着播放位置滚动高亮）/ 没拿到（显示具体原因）。
            **没有歌词就显示「暂无歌词」+ 原因，绝不编造文本**——这是 SPEC 里写死的红线。 */}
        <div
          className="music-lyric-slot"
          title={
            lyricLoading
              ? '正在查歌词…'
              : lyric?.ok
                ? lyric.source === 'cache'
                  ? '歌词（来自本地缓存）'
                  : lyric.source === 'netease'
                    ? '歌词（来自网易云）'
                    : '歌词（来自 lrclib.net）'
                : (lyric?.reason ?? '暂无歌词')
          }
        >
          {lyricLoading ? (
            <span className="music-lyric-tip">正在查歌词…</span>
          ) : lyricLines.length > 0 ? (
            <>
              <div className="music-lyric-scroll" ref={lyricScrollRef}>
                {lyricLines.map((ln, i) => (
                  <div
                    key={`${ln.time}-${i}`}
                    ref={i === lyricActive ? lyricActiveRef : null}
                    className={`music-lyric-row ${canSeekNow ? 'seekable' : ''} ${
                      i === lyricActive ? 'active' : ''
                    }${preludeLeft > 0 && i === 0 ? ' next' : ''}`}
                    data-time={ln.time}
                    // 点某句直接跳到那句（用户反馈「鼠标放在歌词上样式没变」）：
                    // 只有真能跳（canSeekNow）才给手型和点击，跳不动的播放器不装样子。
                    title={canSeekNow ? `点这句跳到 ${fmtDuration(ln.time)}` : undefined}
                    onClick={canSeekNow ? () => jumpToSec(ln.time) : undefined}
                  >
                    {/* 整句超出歌词栏时：当前句自动往返滚，悬停任意一行也滚 */}
                    <MarqueeText text={ln.text} />
                  </div>
                ))}
              </div>
              {/* 前奏期（还没到第一句）给一行明确倒计时，免得一片灰看着像坏了——用户 m06418 */}
              {preludeLeft > 0 ? (
                <span className="music-lyric-tip music-lyric-prelude">
                  前奏中 · 还有 {Math.ceil(preludeLeft)} 秒开唱
                </span>
              ) : null}
            </>
          ) : (
            <>
              <span className="music-lyric-tip">暂无歌词</span>
              {lyric && !lyric.ok && lyric.reason ? (
                <span className="music-lyric-why">{lyric.reason}</span>
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* 参考图（用户 m02652）：控制行＝播放按钮一排。
          用户 m03435「喇叭移到下一首的右边，所以播放和切换要位于歌名的正下方中心位置」：
          .music-control-row 与上面 .music-main 同分栏（左栏 212 / 分隔线 / 右栏 212），
          三个按钮在左栏内居中 ⇒ 正好落在「封面＋歌名」那块的正下方；
          喇叭（.music-extra）绝对定位贴在「下一首」右外侧，既不挤压按钮、也不再吊在整岛最右端。
          容器仍是 .music-ctl、三个按钮仍是 .music-btn、音量仍包在 .music-volume 里，保住 e2e 断言口径 */}
      <div className="music-control-row">
        <div className="music-ctl">
          <div className="music-ctl-buttons">
            {/* 用户 m04117「可以把封面等ui分开一点布局，这样子可以填满这个界面，这样两边的黑边就不会很多余，
                还有就是歌词ui放切上一首的旁边」：
                整行两段 —— .music-ctl-mid（「词」+ 三按钮，居中）/ .music-extra（喇叭，贴最右）。
                中间那组 flex:1 吃掉剩余宽度，「词」贴着「上一首」左边，两端不再留黑边。
                歌词后来由用户 m04986（2026-11-16）重新授权并实现（SPEC-music-lyric），
                这枚按钮开合右侧真实歌词栏；类名沿用 `.music-word` 是历史命名，不为改名动 e2e。 */}
            <div className="music-ctl-mid">
              <button
                type="button"
                className={`music-word ${lyricOpen || desktopLyricOn ? 'on' : ''}`}
                title={
                  lyricOpen
                    ? canDesktopLyric
                      ? '关闭岛内歌词，打开网易云桌面歌词'
                      : '收起歌词栏（需开启后台控制才能用桌面歌词）'
                    : desktopLyricOn
                      ? '关闭网易云桌面歌词'
                      : '展开歌词栏；再点一次换成桌面歌词'
                }
                aria-label="歌词"
                aria-expanded={lyricOpen}
                aria-pressed={lyricOpen || desktopLyricOn}
                onClick={onWordClick}
              >
                词
              </button>
              <button
                type="button"
                className="music-btn"
                title="上一首"
                aria-label="上一首"
                disabled={busy !== null}
                onClick={() => ctl('prev')}
              >
                <IcoPrev />
              </button>
            <button
              type="button"
              className={`music-btn music-btn-main ${music?.playing ? 'on' : ''}`}
              title={music?.playing ? '暂停' : '播放'}
              aria-label={music?.playing ? '暂停' : '播放'}
              aria-pressed={music?.playing === true}
              disabled={busy !== null}
              onClick={() => ctl('toggle')}
            >
              {music?.playing ? <IcoPause /> : <IcoPlay />}
            </button>
            <button
              type="button"
              className="music-btn"
              title="下一首"
              aria-label="下一首"
              disabled={busy !== null}
              onClick={() => ctl('next')}
            >
              <IcoNext />
            </button>
            </div>

            <div className="music-extra">
              <div
                ref={volBoxRef}
                className={`music-volume ${music?.canVolume !== true ? 'off' : ''}`}
                title={music?.canVolume === true ? '当前播放应用的音量（只影响这个应用）' : '没找到这个播放应用的音量，无法单独调'}
              >
                {/* 平时只留喇叭按钮；点一下展开竖直音量条，再点收起（用户 m02462 / m02917） */}
                <button
                  type="button"
                  className={`music-vol-toggle ${volOpen ? 'open' : ''}`}
                  aria-label="音量"
                  aria-expanded={volOpen}
                  title="点击展开/收起音量"
                  onClick={() => setVolOpen((v) => !v)}
                >
                  <IcoVolume />
                </button>
                {/* 竖直弹出层：input 常驻 DOM（不条件渲染），保住既有 e2e 对 .music-volume input[type=range] 的断言 */}
                <div className={`music-vol-pop ${volOpen ? 'open' : ''}`}>
                  <input
                    ref={volInputRef}
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={volume}
                    disabled={music?.canVolume !== true}
                    aria-label="当前播放应用的音量"
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      setVolLocal(v)
                      sendVolume(v)
                    }}
                  />
                  {/* 透明拖动热区：盖住整条滑块，按在任意位置都能拖。
                      复用 m03141「加宽热区」的思路，但不再受原生滑条命中死角限制（用户 m04432） */}
                  <div
                    className="music-vol-drag"
                    onPointerDown={volDragStart}
                    onPointerMove={volDragMove}
                    onPointerUp={volDragEnd}
                    onPointerCancel={volDragEnd}
                  />
                  <span className="music-volume-num">{music?.canVolume === true ? `${Math.round(volume * 100)}%` : '--'}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** 页标签：页头图标组件 + 名称（对照视频里每页左上角的彩色小图标 + 页名）；图标用线性 SVG，不用 emoji。
 *  2026-11-24：五页不再各配一种颜色，配色统一交给主题的 --accent（SPEC-island-themes），
 *  页面身份由图标形状区分；这里只留图标与名称，不再携带色值。 */
const PAGE_META: { icon: () => React.JSX.Element; label: string }[] = [
  { icon: IcoCheck, label: '待办' },
  { icon: IcoShelf, label: '置物架' },
  { icon: IcoBell, label: '通知' },
  { icon: IcoCal, label: '日程' },
  { icon: IcoMusic, label: '音乐' },
  { icon: IcoNote, label: '随手记' },
]

/**
 * 收起态歌词条（SPEC-collapsed-lyric-bar）。
 *
 * 参考视频里的形态：播放时整条胶囊切成「封面 + 岛仔 + 当前一句歌词 + 节奏图标」，
 * 不播放/没歌词时原样显示时间电量等状态组件。
 *
 * 为什么单独一个组件：音乐状态每秒都在推（播放位置），放在 App 根会让整棵岛跟着
 * 4Hz 重渲染；这里自己订阅，只重渲染这一条。
 *
 * 为什么挂载时主动 musicGet()：收起态是常态，用户不会为了歌词先点开音乐页；
 * 主进程的桥接是懒启动的，这里就是「有人用音乐」的那只手。musicDemand 每 60 秒续一次租，
 * 卸载时交还，桥接按既有 2 分钟空闲规则回收。
 */
function CollapsedStatusRow({
  enabled,
  order,
  renderItem,
  onLyricMode,
  petEnabled,
  petSkin,
  petMode,
  mood
}: {
  /** 设置里「收起胶囊显示歌词」；关掉时完全不碰音乐桥接 */
  enabled: boolean
  order: CollapsedKey[]
  renderItem: (k: CollapsedKey) => React.JSX.Element | null
  /** 歌词条是否生效（决定岛根类名与窗口宽度上限），只在切换时回调 */
  onLyricMode: (on: boolean) => void
  petEnabled: boolean
  petSkin: string
  petMode: string
  mood: 'idle' | 'happy'
}): React.JSX.Element {
  const [music, setMusic] = useState<MusicState | null>(null)
  /** 歌词结果连同它对应的查询键一起存：只有键与当前歌曲一致的结果才拿来显示 */
  const [lyric, setLyric] = useState<{ key: string; result: LyricResult } | null>(null)
  const [, setTick] = useState(0)
  const [coverErr, setCoverErr] = useState('')
  const lyricForRef = useRef('')
  /** 本次挂载首次拿到音乐快照时的歌曲键：用于区分「刚重建、歌词在查」与「同一挂载内换歌」 */
  const mountKeyRef = useRef<string | null>(null)
  /** 最近一次收到音乐快照的时刻：心跳发现太久没回包时补一次 musicGet（桥接可能被回收过） */
  const stateAtRef = useRef(0)
  /** 收到快照时的播放位置与时刻：两次快照之间按真实流逝时间外推（与音乐页同一口径） */
  const posBaseRef = useRef<{ pos: number; at: number } | null>(null)

  useEffect(() => {
    if (!enabled) return
    let alive = true
    ensureClockWatcher()
    const apply = (s: MusicState): void => {
      if (!alive) return
      stateAtRef.current = Date.now()
      setMusic(s)
    }
    window.island.musicDemand(true)
    void window.island.musicGet().then(apply)
    const off = window.island.onMusicState(apply)
    // 60 秒续一次「有人用」；若桥接被回收/崩溃，超过 15 秒没有回包就重新拉起。
    // 为什么不用更密的心跳：桥接正常时每秒都在推，60 秒续租足够覆盖 120 秒租期。
    const beat = window.setInterval(() => {
      window.island.musicDemand(true)
      if (Date.now() - stateAtRef.current > 15_000) {
        void window.island.musicGet().then(apply)
      }
    }, 60_000)
    return () => {
      alive = false
      off()
      window.clearInterval(beat)
      window.island.musicDemand(false)
    }
  }, [enabled])

  // 新快照到达：记下外推基准；换歌时旧歌词不能闪到新歌上，查询键会自然换掉
  useEffect(() => {
    if (!music) return
    posBaseRef.current = { pos: music.position, at: performance.now() }
  }, [music?.title, music?.artist, music?.position, music?.playing])

  const lyricKey =
    music?.active && music.title
      ? `${music.title}|${music.artist}|${music.album}|${Math.round(music.duration)}`
      : ''
  /** 只有与当前歌曲同一个键的歌词才作数：换歌时旧结果立刻作废，不闪到新歌上 */
  const lyricNow = lyric && lyric.key === lyricKey ? lyric.result : null
  const hasLyric = !!lyricNow?.ok && (lyricNow.lines?.length ?? 0) > 0

  // 播放中每 250ms 重算一次当前句；暂停/无会话不空转
  useEffect(() => {
    if (!enabled || !music?.active || !music.playing || !hasLyric) return
    const id = window.setInterval(() => setTick((n) => (n + 1) % 1_000_000), 250)
    return () => window.clearInterval(id)
  }, [enabled, music?.active, music?.playing, hasLyric])

  useEffect(() => {
    if (!enabled || !lyricKey) return
    if (lyricForRef.current === lyricKey) return // 当前歌已经查过（成功或失败只查一次）
    lyricForRef.current = lyricKey
    // 换歌先清掉上一首的结果：联网查歌词最长要 6 秒，不能让新歌开头亮着旧歌词
    setLyric(null)
    let alive = true
    void window.island
      .lyricGet({
        title: music?.title ?? '',
        artist: music?.artist ?? '',
        album: music?.album ?? '',
        duration: music?.duration ?? 0
      })
      .then((r) => {
        if (alive) setLyric({ key: lyricKey, result: r })
      })
      .catch(() => {
        if (alive) {
          setLyric({
            key: lyricKey,
            result: {
              ok: false,
              title: music?.title ?? '',
              artist: music?.artist ?? '',
              source: 'none',
              lines: [],
              reason: '查歌词时出错了，稍后再试'
            }
          })
        }
      })
    return () => {
      alive = false
      // 查询被中途取消（关开关 / 换歌）时让出标记，下次还能再查一次
      if (lyricForRef.current === lyricKey) lyricForRef.current = ''
    }
  }, [enabled, lyricKey, music?.title, music?.artist, music?.album, music?.duration])

  const lines = hasLyric ? (lyricNow?.lines ?? []) : []
  /**
   * 位置：播放器报时长就按快照 + 最多 0.9 秒外推（与音乐页一致）；
   * 网易云这类不报时长的，用模块级进度钟自己数。
   */
  const playing = music?.playing === true
  const pos = (() => {
    if (!music?.active) return 0
    if (music.duration > 0) {
      const base = posBaseRef.current
      const extra = playing && base ? Math.min((performance.now() - base.at) / 1000, 0.9) : 0
      return Math.min(music.duration, Math.max(0, (base?.pos ?? music.position) + extra))
    }
    return clockNow()
  })()
  // 当前句：取「开始时间 ≤ 当前位置」的最后一行；前奏期没有亮句
  let activeIdx = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].time <= pos + 0.15) activeIdx = i
    else break
  }
  /** 前奏期显示第一句但压暗，既不是空白也不假装已经唱到 */
  const prelude = activeIdx < 0 && lines.length > 0
  const lineText = activeIdx >= 0 ? lines[activeIdx].text : (lines[0]?.text ?? '')
  /**
   * 歌词条只在**正在播放**且有歌词时生效（2026-11-29 用户「我没播放音乐，怎么岛还是这样」）。
   * 原来 `active` 只要求有音乐会话，暂停也保留歌词条方便看词/继续播放；但暂停/残留的
   * 媒体会话（浏览器、Rainmeter、微信等）会让岛长时间停在歌词条，用户不认这个状态。
   * 暂停即回到普通胶囊；要继续播放去音乐页或让播放器自己恢复。
   */
  const active = enabled && music?.active === true && music.playing === true && lines.length > 0

  /**
   * 上报「歌词条是否生效」。
   * 必须等拿到音乐快照（`music !== null`）再报：每次展开都会卸载本组件，收起重建时
   * 初始 `music` 是 null、`active` 暂时为 false；若此时照报 false，会把 App 里的歌词模式
   * 清掉——收起那一帧先按普通胶囊量宽（139），拿到快照后再撑到 400，窗口分两步跳
   * （2026-11-28 第三轮实测，用户说的「抖动 / 显示不完整」之一）。
   * 不用 cleanup 回报 false：卸载是展开造成的，不是歌词失效；真正的失效会由下一次
   * 音乐状态推送（active=false）或关开关走到这里。
   */
  // 用 layout effect 而不是普通 effect：歌词条渲染与「歌词模式」类名必须在同一帧生效。
  // 普通 effect 在绘制后才跑，会先画一帧「歌词条挤在普通胶囊宽度里（195）」，再撑到 400
  // （2026-11-28 第四轮：再打开设置开关时实测到）。
  useLayoutEffect(() => {
    if (!enabled) {
      onLyricMode(false)
      return
    }
    if (!music) return
    // 暂停/没在播：立刻退出歌词模式，退回普通胶囊（不能等歌词查询结果）
    if (!music.active || !music.playing) {
      onLyricMode(false)
      return
    }
    // 本次挂载第一次拿到音乐快照时先记下它：收起后组件重建、歌词还在查（缓存/联网），
    // 这时报 false 会让 App 先按普通胶囊量宽，随后再撑到 400（两步跳）。
    // 等同一首歌的歌词查完再确认；同一挂载内换歌（key 变了）则立即回落，避免宽胶囊空撑。
    const settled = !!lyric && lyric.key === lyricKey
    if (mountKeyRef.current === null) mountKeyRef.current = lyricKey
    if (!settled) {
      if (lyricKey === mountKeyRef.current) return
      onLyricMode(false)
      return
    }
    onLyricMode(active)
  }, [enabled, music, music?.active, music?.playing, active, hasLyric, lyric, lyricKey, onLyricMode])

  if (!active) return <>{order.map((k) => renderItem(k))}</>

  const coverOk = !!music?.cover && coverErr !== music.cover
  const title = `${music?.title ?? ''}${music?.artist ? ` - ${music.artist}` : ''}`
  return (
    <div
      className={`collapsed-lyric${playing ? '' : ' paused'}`}
      role="group"
      aria-label={`正在播放${title ? `《${title}》` : ''}，歌词：${lineText}`}
      title={title ? `${title}\n${lineText}` : lineText}
    >
      <span className="cl-cover" aria-hidden="true">
        {coverOk ? (
          <img src={music?.cover ?? ''} alt="" onError={() => setCoverErr(music?.cover ?? '')} />
        ) : (
          <span className="cl-cover-ph">
            <IcoMusic />
          </span>
        )}
      </span>
      {petEnabled && petMode === 'island' && (
        <span className="cl-pet" aria-hidden="true">
          <Pet skin={petSkin} mood={mood} size="tiny" />
        </span>
      )}
      <MarqueeText
        key={lineText}
        className={`cl-text${prelude ? ' prelude' : ''}`}
        text={lineText}
      />
      {/* 右侧播放/暂停按钮（2026-11-28 第三轮）：原来三根竖条既没有按钮观感、又偏下，
          用户要求换掉。播放中显示暂停图标，暂停时显示播放图标，点击只切播放状态、不展开岛。 */}
      <button
        type="button"
        className={`cl-play${playing ? ' playing' : ''}`}
        aria-label={playing ? '暂停' : '继续播放'}
        title={playing ? '暂停' : '继续播放'}
        onClick={(e) => {
          // 只切播放状态，不冒泡到岛根（否则会同时展开岛）
          e.stopPropagation()
          void window.island.musicControl('toggle')
        }}
      >
        {playing ? <IcoPause /> : <IcoPlay />}
      </button>
    </div>
  )
}

export default function App(): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  // 岛主题（SPEC-island-themes）：默认亮色玻璃，mount 后从 prefs 回填。
  // 除了写 <html data-theme>，还留一份 state 给「真透视」抓屏循环判条件。
  const [islandTheme, setIslandTheme] = useState<IslandTheme>('glass-light')
  // 岛背后的桌面底图（data URL，只在内存里）。两套玻璃主题都需要，换到纯黑极简立刻清空。
  /**
   * 真透视底图 + 它是哪一「形态」抓的（SPEC-backdrop-refresh-fast 2026-11-29 修订）。
   * 收起态抓的是屏幕顶部一条窄图，展开后直接拉满会把整块玻璃染成那条图的颜色
   * （用户看到的「窗口是黑的、岛是蓝的」就是这个）；形态对不上时宁可先不显示。
   */
  const [backdrop, setBackdrop] = useState<{ url: string; open: boolean } | null>(null)
  /**
   * 持续抓屏流（SPEC-backdrop-live-stream，2026-11-29）：快照轮询的地板是 0.72s 一拍，
   * 用户要求「无延迟」，改成渲染层持有一条屏幕视频流，逐帧取窗口左右两列像素合成底图。
   * liveActive=底图来自视频流；false 时用上面的快照兜底。
   */
  const [liveActive, setLiveActive] = useState(false)
  /**
   * 画布上已经画过至少一帧。canvas 元素常驻挂载，没画过之前用 visibility:hidden +
   * 静态玻璃兜底；画过之后即使停流（mono）也保留最后一帧，切主题时不至于退回兜底。
   */
  const [canvasReady, setCanvasReady] = useState(false)
  /** 换流（避让隐藏后重新显示）时 +1，让绘制循环重新挂到新 video 上 */
  const [liveGen, setLiveGen] = useState(0)
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const liveVideoRef = useRef<HTMLVideoElement | null>(null)
  const liveStreamRef = useRef<MediaStream | null>(null)
  /** 快照兜底路径的「立刻抓一拍」触发器：展开时不用等满 2s 的收起态节拍 */
  const snapshotKickRef = useRef<(() => void) | null>(null)
  const liveMetaRef = useRef<{
    scaleFactor: number
    displayBounds: { x: number; y: number; width: number; height: number }
  } | null>(null)
  // 底图亮度档（0~1，2026-11-25）：`--island-lit`，让暗色玻璃在亮背景上自动加深。
  const [backdropLit, setBackdropLit] = useState(0)
  const [now, setNow] = useState(() => new Date())
  const [battery, setBattery] = useState<number | null>(null)
  // 充电中（status:snapshot 一直带着 charging，UI 从未用过——电量态轮次开始消费）
  const [charging, setCharging] = useState<boolean>(false)
  // Wi-Fi 快照（收起态 US-005）；null = 读不到，不显示图标
  const [wifi, setWifi] = useState<WifiSnapshot | null>(null)
  const [mood, setMood] = useState<'idle' | 'happy'>('idle')
  // 桌宠皮肤（SPEC-deskpet-skin）：默认胶囊（升级前的老形象），mount 后从 prefs 回填。
  // 为什么不和 pagesCustom 合成一个 state：皮肤改动是「设置页单选」，频率与页面裁剪不同，
  // 且它只影响一处渲染，单独一份更好读。
  const [petSkin, setPetSkin] = useState<string>('capsule')
  // 桌宠出现模式（SPEC-deskpet-out）：'window' 时岛里不画桌宠——它出门了。
  // 与 petSkin 同一份 prefs，同样「先默认后异步回填」，同样不吃 dirty。
  const [petMode, setPetMode] = useState<string>('island')
  // 时钟显示档位（SPEC-clock-date-format）：默认仅时间，mount 后从 prefs 回填
  const [clockFormat, setClockFormat] = useState<ClockFormat>('time')
  // 「词」第二下是否召唤桌面歌词（SPEC-desktop-lyric-setting）：默认开，与主进程缺失值一致
  const [desktopLyricEnabled, setDesktopLyricEnabled] = useState(true)
  // 收起态歌词条（SPEC-collapsed-lyric-bar）：默认开，与主进程缺失值一致
  const [collapsedLyricEnabled, setCollapsedLyricEnabled] = useState(true)
  // 歌词条是否正在生效：用于岛根类名（固定宽度）与收起态宽度上限
  const [lyricMode, setLyricMode] = useState(false)
  // 尺寸上报是 ResizeObserver 回调，读不到最新 state；用 ref 保证与类名同一时刻生效
  const lyricModeRef = useRef(false)
  /**
   * 歌词条进出时临时关掉 `.island` 的宽度过渡（2026-11-28 用户「有卡顿、不完整」）。
   * 窗口宽度是主进程一次性 setBounds，而岛自身有 220ms 宽度过渡：切进来时岛先在过渡里
   * 变大、ResizeObserver 80ms 后才按量到的中间宽度去追窗口，右边被窗口裁掉、窗口一截一截跳。
   * 关掉过渡后宽度一步到位，再用下面这次立即上报把窗口同一帧改到位，两项一起完成。
   */
  const [lyricSnap, setLyricSnap] = useState(false)
  const lyricSnapTimer = useRef<number | null>(null)
  const onLyricMode = useCallback((on: boolean) => {
    // 展开时 CollapsedStatusRow 会卸载，它的清理回调会报 false——那只是组件生命周期，
    // 不代表「歌词条不该出现」。若照单全收，收起那一帧会先按普通胶囊量宽，紧接着再被歌词条
    // 撑到 400，窗口分两步跳（2026-11-28 第三轮用户说的「抖动 / 显示不完整」）。
    // 展开期间保留上一次的 true，收起时才能一次按歌词条宽度到位；真正的失效（音乐停了、
    // 关了开关）发生在收起态，那时 expandedRef 为 false，照常处理。
    if (!on && expandedRef.current) return
    if (lyricModeRef.current === on) return
    lyricModeRef.current = on
    setLyricMode(on)
    setLyricSnap(true)
    if (lyricSnapTimer.current !== null) window.clearTimeout(lyricSnapTimer.current)
    lyricSnapTimer.current = window.setTimeout(() => setLyricSnap(false), 300)
    // 等 React 把类名刷进 DOM、布局稳定后再量一次最终宽度，直接上报；
    // 不等 ResizeObserver 的 80ms 防抖去追过渡中间态（那时窗口已经晚了一截）
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const el = islandRef.current
        if (!el || expandedRef.current) return
        window.island.setCollapsedWidth(Math.ceil(el.getBoundingClientRect().width), lyricModeRef.current)
      })
    })
  }, [])
  const [page, setPage] = useState(0)
  // 组件首页（SPEC-island-widget-grid）：'grid' = 展开后的 iOS 组件网格；数字 = 对应功能页。
  // 收起再展开总是回到网格；点组件或翻页才进具体页。注意它与 page 是两层：
  // page 决定渲染哪一页，view 只决定「现在是在网格还是在页面」。
  const [view, setView] = useState<'grid' | number>('grid')
  // 组件网格容器与页面内容容器的 ref：缩放动画要量两者的矩形
  const gridRef = useRef<HTMLDivElement | null>(null)
  const pageFadeRef = useRef<HTMLDivElement | null>(null)
  // 点组件时的屏幕矩形（缩放动画的起点）。view 变化后的 layout effect 消费一次后清空。
  const zoomFromRef = useRef<DOMRect | null>(null)
  // 这次返回网格是不是从「歌词面板展开」的宽页离开（SPEC-lyric-marquee-view-transition）：
  // 宽页与网格差太多，非等比缩放会拉宽压扁；这条路径改由岛本体收窄 + 网格淡入。
  const zoomFromLyricRef = useRef(false)
  // 尺寸补间的起点（视觉 px）与进行中标记：歌词面板开合、歌词页返回网格时，
  // 让岛本身在旧/新尺寸之间平滑变形，而不是一帧跳过去（2026-11-28 用户「变宽很突兀」）。
  const morphStartRef = useRef<{ w: number; h: number } | null>(null)
  const islandMorphRef = useRef(false)
  /** 取消当前形态补间（连续换挡时以现场尺寸为新起点） */
  const islandMorphCancelRef = useRef<(() => void) | null>(null)
  // 页面裁剪（US-032）：显示哪些页面 + 收起态组件开关；page 4 是「页面管理」面板本身。
  // 偏好走主进程 prefs.json（IPC），localStorage 跨重启会丢（本机实测），所以初始先默认全开，
  // mount 后异步取回真实偏好再应用——与电量/网络快照同为「先默认后异步回填」的既有模式。
  const [pagesCustom, setPagesCustom] = useState<PagesCustom>(defaultPagesCustom)
  const enabledPages = pagesCustom.pages
  // 用户一旦在面板里改过（dirty）就不再接受启动回填，避免覆盖用户操作
  const pagesCustomDirty = useRef(false)
  // 组件卡尺寸（SPEC-widget-sizes）：键 = 页面索引，缺失 = 小卡。
  // 与 pagesCustom 分开存，理由见 shared/types.ts 的 WidgetSizes 注释。
  const [widgetSizes, setWidgetSizes] = useState<WidgetSizes>({})
  const widgetSizesDirty = useRef(false)
  // 组件网格编辑态：长按 350ms 进入，抖动 + 「完成」；点待办卡弹尺寸菜单。
  const [gridEdit, setGridEdit] = useState(false)
  const [sizeMenuPage, setSizeMenuPage] = useState<number | null>(null)
  const gridHoldTimer = useRef<number | null>(null)
  /** 网格滚动容器（混排时拖动到上下边缘要自动滚动） */
  const gridBodyRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    let alive = true
    window.island
      .prefsGet()
      .then((prefs) => {
        if (!alive) return
        // 皮肤不受 pagesCustomDirty 影响（是另一份偏好），先无条件应用
        if (typeof prefs.petSkin === 'string') setPetSkin(prefs.petSkin)
        if (typeof prefs.petMode === 'string') setPetMode(prefs.petMode)
        if (prefs.clockFormat) setClockFormat(prefs.clockFormat)
        if (typeof prefs.desktopLyricEnabled === 'boolean') setDesktopLyricEnabled(prefs.desktopLyricEnabled)
        if (typeof prefs.collapsedLyric === 'boolean') setCollapsedLyricEnabled(prefs.collapsedLyric)
        setIslandTheme(applyIslandTheme(prefs.islandTheme))
        applyIslandClearInk(prefs.islandClearInk)
        // 尺寸是独立偏好项，不受 pagesCustomDirty 影响；用户改过就不再被启动回填覆盖
        if (!widgetSizesDirty.current) setWidgetSizes(normalizeWidgetSizes(prefs.widgetSizes))
        if (pagesCustomDirty.current) return
        const v = normalizePagesCustom(prefs.pagesCustom)
        if (v) setPagesCustom(v)
      })
      .catch(() => {
        /* 读不到就用默认全开 */
      })
    return () => {
      alive = false
    }
  }, [])
  // 通知未读数（收起态红点用；仅在通知页加载/标记时更新）
  const [notifyUnread, setNotifyUnread] = useState(0)
  // 新消息到岛横幅（参考苹果灵动岛）：收起态弹「图标+应用名+标题」，5 秒后收回；
  // 展开态忽略（用户正在看通知页）。后到覆盖先到（多条并发只显示最新一条）。
  const [banner, setBanner] = useState<{ item: NotifyItem; count: number } | null>(null)
  const bannerTimer = useRef<number | null>(null)
  const bannerCountRef = useRef<number>(0)
  // 组件全局快捷键（SPEC-page-shortcuts）：主进程每推来一个页面索引 +1，App 负责切页；
  // 目标页写在 ref 里，tick 只当「有事发生」的信号。切到随手记时由 pending 标记驱动一次聚焦。
  const [openPageTick, setOpenPageTick] = useState(0)
  const lastOpenPageTick = useRef(0)
  const openPageTarget = useRef<number | null>(null)
  const quickFocusPending = useRef(false)
  const hoverRef = useRef(false)
  /* 组件网格拖动的运行时标记（SPEC-widget-drag）。
     声明在这么早的位置，是因为附近的 Esc / 指针回调要读它判断「拖动中」；
     拖动本身的完整逻辑在 openPageFromGrid 附近。 */
  /** 按下但还没起拖时的起点（屏幕 px + 指针 id + 按下的页面）；null = 没有按下中的指针 */
  const gridPress = useRef<{ x: number; y: number; id: number; page: number } | null>(null)
  /** 正在进行的拖动会话；null = 没在拖 */
  const gridDrag = useRef<GridDragSession | null>(null)
  /** 拖动结束后要吞掉紧随的 click，避免松手顺带打开组件页 */
  const gridSwallowClick = useRef(false)
  /** 上面那个标记的失效定时器 */
  const gridSwallowTimer = useRef<number | null>(null)
  /** 拖动中（按下起拖前也算），给 Esc 取消拖动用 */
  const gridDragging = useRef(false)
  // 岛内右键的原生菜单是否打开（SPEC-app-menu-collapse）。菜单是独立窗口：打开瞬间岛会失焦，
  // 光标移向菜单时也会触发 mouseleave。这两条平时都会收岛，菜单开着时必须暂缓，
  // 否则用户还没来得及点「暂时隐藏灵动岛」，岛就缩回去了（2026-11-25 用户报障）。
  const appMenuOpenRef = useRef(false)
  // 面板开合要把岛尺寸从 340 布局 px 跳到 max-content（不可过渡），
  // 需要在该次渲染后立刻量最终尺寸并同步窗口（见下面的 layout effect）。
  const [lyricPanelOpen, setLyricPanelOpen] = useState(false)
  const onLyricOpenChange = useCallback((open: boolean) => {
    // 点「词」是同步回调，此刻岛还是旧尺寸：记下来当尺寸补间的起点。
    // （MusicPanel 的 effect 还会补调一次，那次拿到的是新尺寸，但那时补间已经消费完这个 ref。）
    const r = islandRef.current?.getBoundingClientRect()
    if (r && r.width > 0 && r.height > 0) morphStartRef.current = { w: r.width, h: r.height }
    setLyricPanelOpen((prev) => (prev === open ? prev : open))
  }, [])
  // US-036 诊断探针：让 blur 回调读到最新 expanded（useEffect 闭包会过期）
  const expandedRef = useRef(false)
  expandedRef.current = expanded
  // ResizeObserver 的闭包拿不到最新 view：用它判断「这次量到的是不是网格尺寸」
  const viewRef = useRef<'grid' | number>(view)
  viewRef.current = view
  // 展开/收起入场动画进行中（缩放会让 rect 偏小，ResizeObserver 这段时间不报尺寸）
  const entranceRef = useRef<'open' | 'close' | null>(null)
  // 各页上次量到的尺寸：切页前先按它把窗口扩好，新页渲染完时窗口往往已经到位，
  // 把「变大」那条路径的空白压到 0（首次访问某页没有缓存，仍走回执等待，SPEC-switch-size-sync）。
  const pageSizeCache = useRef<Record<number, { w: number; h: number }>>({})
  // 组件网格的尺寸：返回网格也要提前扩窗（网格 362 比多数页高，2026-11-24 快速点击实测
  // 窗口比岛矮 27.5px、持续约 100ms，网格底部被裁——就是用户说的「点太快有点卡」）。
  const gridSizeCache = useRef<{ w: number; h: number } | null>(null)
  // 最近一次上报/打算用的窗口尺寸。window.innerHeight 要等主进程 setBounds 生效才更新，
  // 切页时若只看它，会把「已经在扩窗路上」的目标页误判成放不下、多等一次回执（约 30ms 空白）。
  const intendedWinSize = useRef<{ w: number; h: number } | null>(null)
  /**
   * 上报展开尺寸的**唯一入口**，带 1px 死区（2026-11-27）。
   *
   * 为什么要在渲染层也拦一道：主进程虽有同样的死区，但每帧都发一次 invoke 仍然是
   * 一次 IPC + 主进程一轮 clamp/比较。用户机器上量出来的尺寸会因 0.75 缩放取整来回抖
   * ±1px，探针实测这种抖动会把补间从 244ms 拖到 448ms（旧版 animateTo 每次上报都重置计时）。
   * 现在主进程已改成方向不变不重置，这里再拦一道，抖动连 IPC 都不发。
   */
  const lastReportedSize = useRef<{ w: number; h: number } | null>(null)
  const reportExpandedSize = useCallback((w: number, h: number): Promise<unknown> => {
    const last = lastReportedSize.current
    // 死区内的重复上报直接当「窗口已经是这个尺寸」——上次已经报过，主进程执行过了，
    // 所以等回执的调用方（切页）立即继续是对的，不会白等 300ms 兜底
    if (last && Math.abs(w - last.w) <= 1 && Math.abs(h - last.h) <= 1) return Promise.resolve()
    lastReportedSize.current = { w, h }
    return window.island.setExpandedSize(w, h)
  }, [])
  /**
   * 只扩不缩：先缩小会让当前还显示着的旧页被窗口裁一瞬，得不偿失。
   * 2px 余量（2026-11-27）：1px 时，量出来的尺寸只要因缩放取整比窗口小 1px 就误判成
   * 「放得下」而不扩窗；反之又多报一次。2px 与主进程的 1px 死区配合，抖动不上报。
   */
  const growWindowTo = useCallback((c: { w: number; h: number } | null | undefined) => {
    if (!c || !expandedRef.current) return
    if (c.w > window.innerWidth + 2 || c.h > window.innerHeight + 2) {
      intendedWinSize.current = c
      reportExpandedSize(c.w, c.h)
    }
  }, [reportExpandedSize])
  const primeWindowSize = useCallback(
    (i: number) => growWindowTo(pageSizeCache.current[i]),
    [growWindowTo]
  )
  const collapseTimer = useRef<number | null>(null)
  /** US-041：避让回调要调 clearCollapseTimer，但那函数声明在后——用 ref 桥接 */
  const clearCollapseTimerRef = useRef<(() => void) | null>(null)
  const islandRef = useRef<HTMLDivElement | null>(null)
  // 一次拖动只处理一次 dragEnter 的去重标记（dragleave/drop 时复位）
  const dragActive = useRef(false)
  /**
   * 正在把**置物架里的条目**拖出去（2026-11-27）。
   * 系统拖拽的 dataTransfer 类型同样是 'Files'，岛根收到 dragEnter 会以为是「拖文件进岛」，
   * 从而放大窗口、切到置物架页、暂停收起——拖到一半岛自己动起来。用这个标记区分。
   */
  const shelfDraggingRef = useRef(false)

  // 尺寸自适应上报：岛元素按内容自然撑开（CSS max-content），这里量出实际尺寸报给主进程定窗口。
  // 去抖 80ms：避开 width/height 过渡动画的中间值，只在尺寸稳定后上报。
  useEffect(() => {
    const el = islandRef.current
    if (!el) return
    let timer: number | null = null
    const ro = new ResizeObserver(() => {
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        // 入场动画期间 transform 会缩放 rect，量出来偏小；这段的上报由展开/收起
        // 那条路径自己负责，动画结束后再补一次（见 entrance 那段）。
        if (entranceRef.current) return
        // 尺寸补间期间：岛每帧都在变，追着上报会把窗口一路带着缩/长（缩小方向还会裁岛），
        // 由 morphIslandSize 结束时一次性落尺寸。
        if (islandMorphRef.current) return
        const r = el.getBoundingClientRect()
        const w = Math.ceil(r.width)
        const h = Math.ceil(r.height)
        if (w <= 0 || h <= 0) return
        if (el.classList.contains('expanded')) {
          // 页面尺寸已经固定（SPEC-fixed-page-size），这里只处理切页时的一次性变化；
          // 回执由切页那条路径自己等（SPEC-switch-size-sync）
          if (viewRef.current === 'grid') gridSizeCache.current = { w, h }
          intendedWinSize.current = { w, h }
          // 走带 1px 死区的统一入口：这条 RO 上报是尺寸抖动的主要来源
          void reportExpandedSize(w, h)
        } else {
          // 歌词条固定 400 视觉 px，比普通胶囊宽：带上标记让主进程放宽上限（SPEC-collapsed-lyric-bar）
          window.island.setCollapsedWidth(w, lyricModeRef.current)
        }
      }, 80)
    })
    // **必须观测 border-box**：窗口尺寸本来就该跟岛的**外框**走，只测 content-box
    // 会漏掉 padding / 边框变化，岛和窗口对不上。
    ro.observe(el, { box: 'border-box' })
    return () => {
      if (timer !== null) window.clearTimeout(timer)
      ro.disconnect()
    }
  }, [reportExpandedSize])

  /**
   * 歌词条生效/失效的那一帧就把收起态窗口宽度改到位（2026-11-28 第四轮）。
   *
   * 症状：再打开「收起胶囊显示歌词」时，歌词条先按普通胶囊宽度（195）渲染一帧，下一帧才
   * 撑到 400；窗口宽度还要等 ResizeObserver 的 80ms 防抖，右边被裁。
   * `lyric-mode` 类名在本轮提交里已经落到 DOM（子组件用 layout effect 上报），这里紧接着
   * 量最终宽度直接下发；主进程收起态是同步 setBounds，跨进程 1~2 帧窗口才跟上，期间把岛
   * 钳在窗口内，宁可短暂收紧也不让右边被裁。
   */
  const lyricModeFirst = useRef(true)
  useLayoutEffect(() => {
    if (lyricModeFirst.current) {
      lyricModeFirst.current = false
      return
    }
    if (expandedRef.current) return
    const el = islandRef.current
    if (!el) return
    // 注意：这里**不能**用 clampIslandToWindow。钳制会改写内联宽度，紧接着 ResizeObserver
    // 与 onLyricMode 里的 rAF 上报量到的就是「被钳过的窄宽度」，反而把窗口按 140 报回去，
    // 岛永远撑不到 400（2026-11-28 第四轮实测）。窗口由主进程同步 setBounds 跟上，
    // 顶多一帧右侧被裁，比持续挤压更接近正确形态。
    window.island.setCollapsedWidth(Math.ceil(el.getBoundingClientRect().width), lyricModeRef.current)
  }, [lyricMode])

  // 时钟走字
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(id)
  }, [])

  // 新消息横幅：主进程轮询发现新通知时推送。
  // 展开态不立即弹（用户正看着通知页），暂存 pendingBanner，收起瞬间补弹——
  // 否则展开期间错过的消息会被主进程记入 bannerSent，收起后永远看不到横幅。
  // 展开期间同时自增 notifyRefreshTick，让挂载中的 NotifyPanel 重拉列表（否则停在通知页时
  // 新消息要退出重进才出现——2026-11-07 用户实测反馈的 bug）。
  const pendingBanner = useRef<{ item: NotifyItem; count: number } | null>(null)
  const [notifyRefreshTick, setNotifyRefreshTick] = useState(0)
  useEffect(() => {
    window.island.onNotifyArrived((item: NotifyItem) => {
      // 未读数只能从这里来：NotifyPanel 只在展开态且停在通知页时挂载，
      // 它卸载后没人更新 notifyUnread，铃铛数字会一直停在旧值
      // （2026-11-11 用户实测「来通知了岛没反应」就是这条）。所以每条到达都主动重拉一次。
      void window.island
        .notifyList()
        .then((r: NotifyListResult) => setNotifyUnread(r.unread))
        .catch(() => {})
      if (expandedRef.current) {
        // 展开期间累计条数：补弹时一次性显示总数
        if (pendingBanner.current === null) pendingBanner.current = { item, count: 1 }
        else pendingBanner.current = { item, count: pendingBanner.current.count + 1 }
        setNotifyRefreshTick((t) => t + 1)
        return
      }
      showBanner(item)
    })
  }, [])

  const showBanner = (item: NotifyItem): void => {
    if (bannerTimer.current !== null) window.clearTimeout(bannerTimer.current)
    bannerCountRef.current += 1 // 横幅期内每条 +1；收回时清零
    setBanner({ item, count: bannerCountRef.current })
    window.island.setBannerVisible(true) // 收起窗口只有胶囊高，横幅期主进程加高窗口（否则渲染在窗口外看不见）
    announceBannerHold(true) // US-041 横幅优先：正在全屏避让时临时现身
    bannerTimer.current = window.setTimeout(() => {
      setBanner(null)
      bannerCountRef.current = 0
      bannerTimer.current = null
      window.island.setBannerVisible(false)
      announceBannerHold(false)
    }, 5000)
  }

  /** 点击横幅：打开来源应用并立即收回横幅（不收起/展开岛，不动已读水位） */
  const openFromBanner = (): void => {
    if (banner === null) return
    void window.island.notifyOpenSource(banner.item.app, banner.item.launch)
    if (bannerTimer.current !== null) window.clearTimeout(bannerTimer.current)
    setBanner(null)
    bannerCountRef.current = 0
    bannerTimer.current = null
    window.island.setBannerVisible(false)
    announceBannerHold(false)
  }

  // 展开态切回收起态：若有展开期间错过的消息，补弹横幅（带累计条数）
  useEffect(() => {
    if (!expanded && pendingBanner.current !== null) {
      const { item, count } = pendingBanner.current
      pendingBanner.current = null
      bannerCountRef.current = count - 1 // showBanner 内部会 +1，这里预扣使最终显示恰好为 count
      showBanner(item)
    }
  }, [expanded])

  // US-039 验证码横幅：主进程剪贴板轮询识别到验证码时推送。
  // 与通知横幅共用横幅位（后到覆盖先到）；8s 自动消失（验证码时效短）；
  // 展开态忽略、不补弹（SPEC 明确：展开时用户正在操作，补弹无意义）。
  const [codeBanner, setCodeBanner] = useState<string | null>(null)
  const [codeCopied, setCodeCopied] = useState(false)
  const codeBannerTimer = useRef<number | null>(null)
  useEffect(() => {
    window.island.onCodeArrived((code: string) => {
      if (expandedRef.current) return // 展开态不弹不补弹
      showCode(code)
    })
  }, [])
  // 组件快捷键 / 菜单「随手记…」：主进程已经显示并聚焦窗口，这里只把页面切过去。
  // 不能直接用 tick 当切页 effect 的依赖——它不会再归零，后续任何切页都会误触发。
  useEffect(() => {
    return window.island.onOpenPage((target) => {
      openPageTarget.current = target
      setOpenPageTick((n) => n + 1)
    })
  }, [])
  const showCode = (code: string): void => {
    if (codeBannerTimer.current !== null) window.clearTimeout(codeBannerTimer.current)
    setCodeBanner(code)
    setCodeCopied(false)
    window.island.setBannerVisible(true)
    announceBannerHold(true) // US-041 横幅优先
    codeBannerTimer.current = window.setTimeout(() => {
      setCodeBanner(null)
      setCodeCopied(false)
      codeBannerTimer.current = null
      window.island.setBannerVisible(false)
      announceBannerHold(false)
    }, 8000)
  }
  /** 点击验证码横幅 → 复制验证码到剪贴板，横幅提示「已复制」并照常 8s 计时收回 */
  const copyCodeBanner = (): void => {
    if (codeBanner === null) return
    void window.island.clipboardWriteText(codeBanner).then((okFlag) => {
      if (okFlag) setCodeCopied(true)
    })
  }
  const closeCodeBanner = (): void => {
    if (codeBannerTimer.current !== null) window.clearTimeout(codeBannerTimer.current)
    setCodeBanner(null)
    setCodeCopied(false)
    codeBannerTimer.current = null
    window.island.setBannerVisible(false)
    announceBannerHold(false)
  }

  // 新版本横幅（SPEC-update-notification-reliability）：主进程按「同版本每天最多一次」推送。
  // 与验证码横幅共用横幅位（通知 > 验证码 > 更新）；点击打开设置「常规」，展开态忽略。
  const [updateBanner, setUpdateBanner] = useState<string | null>(null)
  const updateBannerTimer = useRef<number | null>(null)
  useEffect(() => {
    const off = window.island.onUpdateAnnounce((version: string) => {
      if (expandedRef.current) return
      if (updateBannerTimer.current !== null) window.clearTimeout(updateBannerTimer.current)
      setUpdateBanner(version)
      window.island.setBannerVisible(true)
      announceBannerHold(true) // US-041 横幅优先
      updateBannerTimer.current = window.setTimeout(() => {
        setUpdateBanner(null)
        updateBannerTimer.current = null
        window.island.setBannerVisible(false)
        announceBannerHold(false)
      }, 6000)
    })
    return off
  }, [])

  /** 点击更新横幅：收回横幅并打开设置「常规」（更新按钮在那一页） */
  const openUpdateBanner = (): void => {
    if (updateBannerTimer.current !== null) window.clearTimeout(updateBannerTimer.current)
    updateBannerTimer.current = null
    setUpdateBanner(null)
    window.island.setBannerVisible(false)
    announceBannerHold(false)
    window.island.openSettings('general')
  }

  /** 通知页「（有新版本）」：收起岛再开设置，避免两个窗口叠在一起 */
  const openUpdateSettings = (): void => {
    if (collapseTimer.current !== null) {
      window.clearTimeout(collapseTimer.current)
      collapseTimer.current = null
    }
    setExpanded(false)
    window.island.setBannerVisible(false)
    window.island.openSettings('general')
  }

  // 电量与 Wi-Fi：首取 + 主进程推送（插拔电源即时刷新）+ 每 60 秒兜底刷新
  // （2026-11-19：原来 60 秒一次，用户断网后最多要等一分半才看到图标）
  //
  // **2026-11-22 改（SPEC-perf-no-sync-ps）**：删掉「每次 pointerdown 顺手拉一次」与 15 秒轮询。
  // 主进程那条状态读取是 PowerShell（本机 830–925 ms），旧实现还是 spawnSync ——
  // 所以「岛里任何一次点击」都可能把整个主进程冻住约 1 秒，用户观感就是「点一下切换就卡」。
  // 实时性现在靠事件：主进程 powerMonitor 插拔电源/休眠恢复会推、TCP 探针翻转会推、
  // 这里的 online/offline 也会强制重读；60 秒轮询只当兵底。
  useEffect(() => {
    let alive = true
    const apply = (s: { battery: number | null; charging: boolean; wifi: WifiSnapshot | null }): void => {
      setBattery(s.battery)
      setCharging(s.charging)
      setWifi(s.wifi)
    }
    const pull = (): void => {
      void window.island.statusSnapshot().then((s) => {
        if (alive) apply(s)
      })
    }
    // 主进程在插拔电源 / 休眠恢复时主动推一份（判定口径与 statusSnapshot 完全一致）
    // onStatusChanged 返回取消订阅函数，cleanup 里必须调，否则重复挂载会叠加监听
    const offStatus = window.island.onStatusChanged((s) => {
      if (alive) apply(s)
    })
    // 系统网络切换（Chromium online/offline、NetworkInformation change）时立刻强制重读，
    // 不等轮询；主进程另有 TCP 探针兜住「连着网但上不了网」这种不发 online 事件的情况。
    const refresh = (): void => {
      void window.island.statusRefresh().then((s) => {
        if (alive) apply(s)
      })
    }
    window.addEventListener('online', refresh)
    window.addEventListener('offline', refresh)
    const conn = (navigator as Navigator & { connection?: EventTarget }).connection
    conn?.addEventListener?.('change', refresh)
    pull()
    const id = window.setInterval(pull, 60_000)
    return () => {
      alive = false
      window.clearInterval(id)
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', refresh)
      conn?.removeEventListener?.('change', refresh)
      offStatus()
    }
  }, [])

  // 开机自启：岛头部那枚胶囊 2026-11-16 按用户 m01514「岛上的这个自启开关去掉吧，
  // 在设置页里即可」删除，岛内不再渲染、也不再订阅 autostart 状态。
  // 唯一的开关在设置窗口「常规」分区（src/renderer/src/settings/SettingsApp.tsx），
  // 主进程 IPC `autostart:get`/`autostart:set`/`autostart:changed` 全部保留不动。

  // 展开/收起的一次性入场动画（2026-11-25 用户「打开和关闭时的震动动画容易卡」）。
  // 窗口由主进程 220ms 单调补间到目标尺寸，`.island` 同时淡入+轻微缩放（styles.css island-open/close）。
  // 缩放动画会让 getBoundingClientRect 返回缩小后的尺寸，所以：
  //   1) 展开前先把过渡临时关掉、量出目标尺寸再开窗；
  //   2) 动画期间 ResizeObserver 不上报（entranceRef）；
  //   3) 动画结束后补一次真实尺寸，避免按动画中的中间值把窗口定小。
  const [entrance, setEntrance] = useState<'open' | 'close' | null>(null)
  entranceRef.current = entrance
  // SPEC-expand-clip：展开入场的起点（收起态外框）与终点（当前页面板外框），都是视觉 px。
  // 入场期间逐帧按窗口实际尺寸在两者之间插值，岛的宽高永远 ≤ 窗口。
  const entranceFromRef = useRef<{ w: number; h: number } | null>(null)
  const entranceToRef = useRef<{ w: number; h: number } | null>(null)
  const firstExpandEffect = useRef(true)
  const reportCurrentSize = useCallback(() => {
    const el = islandRef.current
    if (!el || islandMorphRef.current) return
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return
    if (expandedRef.current) {
      const w = Math.ceil(r.width)
      const h = Math.ceil(r.height)
      if (viewRef.current === 'grid') gridSizeCache.current = { w, h }
      intendedWinSize.current = { w, h }
      reportExpandedSize(w, h)
    } else {
      window.island.setCollapsedWidth(Math.ceil(r.width), lyricModeRef.current)
    }
  }, [reportExpandedSize])
  useLayoutEffect(() => {
    if (firstExpandEffect.current) {
      firstExpandEffect.current = false
      window.island?.setExpanded(expanded)
      return
    }
    const el = islandRef.current
    /**
     * 歌词态切换不做尺寸动画（2026-11-28 第三轮）。
     * 歌词条 400 视觉 px 比展开态 255 宽，点开时宽度是**变窄**：入场插值只在
     * `to.w > from.w && to.h > from.h` 时生效，宽度变窄直接跳过，岛停在 300 而窗口缩到 255，
     * 右边被裁；收起时岛又瞬间变宽到 400、窗口还在补间里，同样被裁。用户要求这一处不要动画。
     * 处理：临时关掉 `.island` 的尺寸过渡，按最终尺寸量一次上报，再让主进程一步 setBounds。
     */
    const lyricToggle = lyricModeRef.current
    let snapTimer = 0
    let releaseClamp: (() => void) | null = null
    /** 这次展开上报尺寸的 Promise：歌词态切换要等主进程收到后才能一步 setBounds */
    let reportPromise: Promise<unknown> | null = null
    if (el) {
      // 量目标尺寸而不是过渡起点：`.island` 有 220ms 的宽高过渡，切到 expanded 的
      // 这一刻量到的是旧的收起尺寸（39），会把窗口开到 114 高、面板底部被裁。
      const prev = el.style.transition
      el.style.transition = 'none'
      const r = el.getBoundingClientRect()
      if (lyricToggle) {
        // 保留 none 到这次尺寸变化落定（400ms 后恢复，届时没有样式变化，不会补播动画）
        snapTimer = window.setTimeout(() => {
          el.style.transition = prev
        }, 400)
      } else {
        el.style.transition = prev
      }
      if (r.width > 0 && r.height > 0) {
        if (expanded) {
          const w = Math.ceil(r.width)
          const h = Math.ceil(r.height)
          if (viewRef.current === 'grid') gridSizeCache.current = { w, h }
          intendedWinSize.current = { w, h }
          reportPromise = reportExpandedSize(w, h)
          if (lyricToggle) {
            releaseClamp = clampIslandToWindow(el, w, h)
          } else {
            // SPEC-expand-clip：记下起点（此刻窗口＝收起态外框）与终点（面板外框）。
            // 这里同步写一次内联宽高，本帧绘制前生效，不能等下面 effect 的 rAF 首帧
            // （否则展开的第一帧岛已是全尺寸、比窗口大，被裁一下）。
            entranceFromRef.current = { w: window.innerWidth, h: window.innerHeight }
            entranceToRef.current = { w, h }
            el.style.setProperty('--entrance-w', `${entranceFromRef.current.w}px`)
            el.style.setProperty('--entrance-h', `${entranceFromRef.current.h}px`)
          }
        } else if (lyricToggle) {
          // 收起：`collapsedWidth` 决定 computeBounds(false) 的宽度，必须跟着歌词条量到的 400 走
          const w = Math.ceil(r.width)
          window.island.setCollapsedWidth(w, true)
          releaseClamp = clampIslandToWindow(el, w, 0)
        }
      }
    }
    if (lyricToggle) {
      setEntrance(null)
      // 从收起歌词条展开到普通页时，宽度是变窄（400 → 255），常规入场插值不生效，
      // 只能走主进程的一步 setBounds。但这一步必须等「新尺寸」先到主进程：
      // 否则会用上一页/初始的尺寸（实测 255×113），岛被 clamp 在窗口里近 1 秒，
      // 用户看到的是「展开后只剩页面顶部一条」（2026-11-28 用户截图报障）。
      // 收起方向没有这个问题（setCollapsedWidth 与 setExpanded 同信道、顺序稳定）。
      let cancelled = false
      if (expanded && reportPromise) {
        void reportPromise.finally(() => {
          if (!cancelled) window.island?.setExpanded(true, true)
        })
      } else {
        window.island?.setExpanded(expanded, true)
      }
      return () => {
        cancelled = true
        window.clearTimeout(snapTimer)
        releaseClamp?.()
        if (el) el.style.transition = ''
      }
    }
    window.island?.setExpanded(expanded)
    setEntrance(expanded ? 'open' : 'close')
    // 入场结束条件：**窗口真的长到目标尺寸**，而不是固定 260ms（2026-11-27 修）。
    // 旧实现固定 260ms 一到就清掉 --entrance-w/h，岛跳到全尺寸；主进程补间一旦被卡住
    // （desktopCapturer 实测 118–192ms，覆盖窗场景还会触发 DWM 重合成），窗口停在半路，
    // 岛就被 `.island { overflow: hidden }` 裁掉——用户视频里的「显示不完整」。
    // 现在逐帧等窗口到位；入场动画本身 220ms，所以至少也等 220ms（否则缩放进半截被掐断会跳）。
    // 2 秒还没到位就放弃等待（主进程严重卡死时的兜底，避免永久停在入场态）。
    const startedAt = performance.now()
    let raf = 0
    let timer = 0
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      window.cancelAnimationFrame(raf)
      setEntrance(null)
      // 等 class 移除后的那一帧再量，此时 transform 已经归零
      window.requestAnimationFrame(() => window.requestAnimationFrame(reportCurrentSize))
    }
    const waitWindow = (): void => {
      const elapsed = performance.now() - startedAt
      const to = entranceToRef.current
      const reached = !to || (window.innerWidth >= to.w - 1 && window.innerHeight >= to.h - 1)
      if ((reached && elapsed >= 220) || elapsed >= 2000) {
        if (!reached) window.island.logDiag(`entrance timeout; win=${window.innerWidth}x${window.innerHeight} to=${to?.w}x${to?.h}`)
        finish()
        return
      }
      raf = window.requestAnimationFrame(waitWindow)
    }
    // 收起没有裁切风险（岛在变小），保持原来的固定时长，改动面最小
    if (expanded) raf = window.requestAnimationFrame(waitWindow)
    else timer = window.setTimeout(finish, 260)
    return () => {
      done = true
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [expanded, reportCurrentSize])

  /**
   * 岛在两种尺寸之间做形状补间：歌词面板开合（220ms）、歌词页返回网格（320ms）。
   *
   * 窗口由主进程用同一条曲线的 16ms 小步补间跟过去。不再一次跳到「并集」——透明窗口
   * 一次大跳变会在合成器里留一帧旧窗口重影（用户录屏里点「词」时看到的「两个岛」）。
   * 岛的宽高这里逐帧自己写，并且每帧都夹在 `innerWidth/innerHeight` 以内：主进程补间
   * 万一被抓屏之类的事情卡住半拍，岛就停在窗口边上等它，宁可慢一帧也不越出窗口被裁
   * （e2e U1g 会逐帧检查这条）。变大时窗口领先（ms-20），变小时窗口滞后（ms+40），
   * 多出来的透明区域看不见。
   * start 是视觉 px；内联 width/height 要除以 zoom 0.75。
   */
  const morphIslandSize = useCallback(
    (start: { w: number; h: number } | null, ms = 220): void => {
      const el = islandRef.current
      if (!el || !expandedRef.current || !start || start.w <= 0 || start.h <= 0) return
      const cancelPrev = islandMorphCancelRef.current
      if (cancelPrev) {
        // 连续换挡：以当前实际尺寸作为新起点，视觉上不会弹回
        cancelPrev()
        const live = el.getBoundingClientRect()
        if (live.width > 0 && live.height > 0) start = { w: live.width, h: live.height }
      }
      // 当前 CSS 已经是换挡后的目标：清掉内联宽高量出终点
      el.style.transition = 'none'
      el.style.width = ''
      el.style.height = ''
      const endR = el.getBoundingClientRect()
      const end = { w: endR.width, h: endR.height }
      if (end.w <= 0 || end.h <= 0) {
        el.style.transition = ''
        return
      }
      if (Math.abs(start.w - end.w) <= 1 && Math.abs(start.h - end.h) <= 1) {
        el.style.transition = ''
        return
      }
      // 高度只在「变矮」时补间。变高时内容已经按终态排版（controls 在终态底部），
      // 钉在旧高度会把底部控件裁掉一截；所以变高时高度等窗口先长高再一步到位。
      const animateHeight = end.h <= start.h + 1
      const grow = end.w > start.w
      const winMs = grow ? Math.max(120, ms - 20) : ms + 40
      islandMorphRef.current = true
      intendedWinSize.current = { w: Math.ceil(end.w), h: Math.ceil(end.h) }
      // 先按起点尺寸钉住（窗口这时还是旧尺寸；若高度先跳到终点，会冒出窗口被裁一帧）
      el.style.width = `${start.w / ZOOM}px`
      el.style.height = `${start.h / ZOOM}px`
      let cancelled = false
      const cleanup = (report: boolean): void => {
        if (cancelled) return
        cancelled = true
        islandMorphCancelRef.current = null
        islandMorphRef.current = false
        el.style.transition = ''
        el.style.width = ''
        el.style.height = ''
        if (!report) return
        const w = Math.ceil(end.w)
        const h = Math.ceil(end.h)
        if (viewRef.current === 'grid') gridSizeCache.current = { w, h }
        intendedWinSize.current = { w, h }
        // 主进程的 expandedSize 在 morphExpandedSize 里已经是这个值，这次上报会被 1px 死区吃掉；
        // 窗口自己的补间还在跑（变小时比岛慢），不会被拽回。
        void reportExpandedSize(w, h)
      }
      islandMorphCancelRef.current = () => cleanup(true)
      // 窗口走小步补间（主进程同步应用，回执 1~2 帧）；拿到回执再起岛补间，避免窗口还没长高岛先变高
      void Promise.resolve(window.island.morphExpandedSize(end.w, end.h, winMs)).then(
        () => {
          if (cancelled) return
          if (!expandedRef.current) {
            // 补间途中岛被收起了：交还给展开/收起链路
            cleanup(false)
            return
          }
          const t0 = performance.now()
          const tick = (): void => {
            if (cancelled) return
            if (!expandedRef.current) {
              cleanup(false)
              return
            }
            const t = Math.min(1, (performance.now() - t0) / ms)
            const e = morphEase(t)
            const wantW = start.w + (end.w - start.w) * e
            // 变矮时一起补高度；变高时等窗口高度到位再一步跳到终态
            const wantH = animateHeight
              ? start.h + (end.h - start.h) * e
              : Math.min(end.h, Math.max(start.h, innerHeight - 0.5))
            // 不越出窗口：窗口回执慢半拍时岛停在窗口边上等它（e2e U1g 逐帧查这条）
            const w = Math.min(wantW, innerWidth - 0.5)
            const h = Math.min(wantH, innerHeight - 0.5)
            el.style.width = `${w / ZOOM}px`
            el.style.height = `${h / ZOOM}px`
            const waited = innerWidth >= end.w - 0.5 && (animateHeight || innerHeight >= end.h - 0.5)
            if (t >= 1 && waited) {
              cleanup(true)
              return
            }
            // 窗口一直不跟（岛被隐藏 / 系统卡死）时不无限等
            if (performance.now() - t0 > ms + 800) {
              cleanup(true)
              return
            }
            window.requestAnimationFrame(tick)
          }
          window.requestAnimationFrame(tick)
        },
        () => cleanup(true)
      )
    },
    [reportExpandedSize]
  )

  /**
   * 音乐页点「词」展开/收起歌词面板（2026-11-28 用户「点词面板变宽很突兀」）。
   *
   * 旧版是硬切：岛一帧内从 255×219 跳到 402×269，只把窗口同步过去。
   * 现在点「词」的处理函数先同步把旧尺寸写进 morphStartRef，本 effect 在 DOM 已经换成
   * 新尺寸的同一帧里把岛钉回旧尺寸，再补间到新尺寸（morphIslandSize）；
   * 窗口先撑到并集，结束后才缩到最终尺寸。
   */
  const lyricPanelFirst = useRef(true)
  useLayoutEffect(() => {
    if (lyricPanelFirst.current) {
      lyricPanelFirst.current = false
      return
    }
    if (!expandedRef.current || viewRef.current !== 4) return
    const start =
      morphStartRef.current ??
      (lastReportedSize.current ? { ...lastReportedSize.current } : null)
    morphStartRef.current = null
    morphIslandSize(start)
  }, [lyricPanelOpen, morphIslandSize])

  // 展开入场期间让岛的宽高跟着窗口长大（SPEC-expand-clip）。
  // 为什么逐帧读窗口尺寸、而不是让 CSS 过渡按固定时长跑：窗口由主进程 setInterval 补间，
  // 主进程一旦被卡住（抓屏 desktopCapturer 实测阻塞 135~192ms 就是实例），窗口会停在原地，
  // 而 CSS 过渡照走 → 岛又比窗口大、又被裁。这里改成「窗口长到哪，岛就长到哪」：
  // 按窗口当前宽高在收起外框与面板外框之间取进度 p，岛的宽高永远不超过窗口。
  // 锚点与窗口一致（顶部对齐、水平居中），所以看起来就是胶囊自然长成面板。
  useEffect(() => {
    const el = islandRef.current
    if (!el) return
    if (entrance !== 'open') {
      el.style.removeProperty('--entrance-w')
      el.style.removeProperty('--entrance-h')
      return
    }
    let raf = 0
    const tick = (): void => {
      const from = entranceFromRef.current
      const to = entranceToRef.current
      if (from && to && to.w > from.w && to.h > from.h) {
        // 窗口 innerWidth/Height 是视觉 px；岛的 width/height 写在 .app（zoom: 0.75）里，
        // 是布局 px，所以要除以 zoom 才是屏幕上看到的大小（不除会小 25%）。
        // 取宽高两个方向进度的较小值，保证任一方向都不超出窗口。
        const pw = (window.innerWidth - from.w) / (to.w - from.w)
        const ph = (window.innerHeight - from.h) / (to.h - from.h)
        const p = Math.min(1, Math.max(0, Math.min(pw, ph)))
        const w = (from.w + (to.w - from.w) * p) / ZOOM
        const h = (from.h + (to.h - from.h) * p) / ZOOM
        el.style.setProperty('--entrance-w', `${w.toFixed(1)}px`)
        el.style.setProperty('--entrance-h', `${h.toFixed(1)}px`)
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => {
      window.cancelAnimationFrame(raf)
      el.style.removeProperty('--entrance-w')
      el.style.removeProperty('--entrance-h')
    }
  }, [entrance])

  // 每次收起（点桌面 / 自动超时 / Esc / 避让）后把视图退回组件网格：
  // 下次展开先看到组件，而不是上次停留的那一页（SPEC-island-widget-grid）。
  useEffect(() => {
    if (!expanded) setView('grid')
  }, [expanded])

  // US-041 全屏避让：主进程隐藏/恢复岛时，渲染层同步收起面板（恢复后回收起态，
  // 不做展开记忆——SPEC 明确）并保证横幅计时器不悬挂（隐藏中横幅 DOM 不可见但 timer 还在跑）。
  const [avoidHidden, setAvoidHidden] = useState(false)
  useEffect(() => {
    window.island.onAvoidChanged((hidden: boolean) => {
      setAvoidHidden(hidden)
      if (hidden) {
        if (expandedRef.current) {
          setExpanded(false)
          expandedRef.current = false
        }
        // 清掉展开态自动收起计时器（隐藏期间没有意义）
        clearCollapseTimerRef.current?.()
      }
    })
  }, [])

  // US-041 横幅优先：通知/验证码横幅弹出时让主进程临时现身（即使正在避让）；
  // 横幅结束后回传 false，主进程按当前全屏状态决定回隐或常驻。
  const announceBannerHold = (on: boolean): void => {
    window.island.requestTempShow(on)
  }

  // 点了桌面/其他程序（窗口失焦）→ 立即收回。
  // 坑（历史）：中文输入法的候选窗不会夺走主窗口焦点（微软拼音等 TSF 输入法不触发 window blur，
  // US-036 诊断日志实锤：打字收岛发生时窗口 hasFocus=true、无 blur），所以 blur 路径
  // 不需要为输入法留延迟——当年的延迟确认是误诊产物，只拖慢了点桌面收起（用户反馈「点桌面
  // 要等一会才开始缩」）。输入法的保护由收起定时器路径的 typing 判据负责（US-036 已修）。
  useEffect(() => {
    window.island.onWindowBlur(() => {
      // 原生右键菜单打开也会让窗口失焦（菜单是独立窗口）。菜单开着时绝不能收岛：
      // 用户刚右键、鼠标还没移到「暂时隐藏灵动岛」，岛缩回去菜单也跟着跳（2026-11-25 报障）。
      if (appMenuOpenRef.current) {
        window.island.logDiag('render blur ignored; app menu open')
        return
      }
      // 「点进度条」这一下不算「用户想收起」：桥接为了点击把播放器顶到前台，岛必然失焦。
      // 窗口给到 2.5 秒（点击动作本身含 120ms 置前台 + 160ms + 100ms + 480ms 收尾，
      // 再加 IPC 往返余量），只在按下过进度条时生效，过完这段时间点桌面仍然正常收起。
      if (Date.now() < blurSuppressUntil) {
        window.island.logDiag('render blur ignored; bar seek in flight')
        return
      }
      hoverRef.current = false
      window.island.logDiag('render blur -> collapse now')
      setExpanded(false)
    })
  }, [])

  // 右键菜单关闭（SPEC-app-menu-collapse → 由 SPEC-island-stay-expanded 取代）：
  // 只复位「菜单开着」的标记；不再按光标位置决定是否收起。岛是否收起只看失焦与 Esc。
  useEffect(() => {
    window.island.onAppMenuClosed(() => {
      appMenuOpenRef.current = false
    })
  }, [])

  // SPEC-island-stay-expanded：展开后不再自动收起，收起定时器不再排程。
  // 这个清理函数保留为空操作守卫（多个避让/展开回调仍会调它，也列在它们的依赖里）。
  const clearCollapseTimer = useCallback(() => {
    if (collapseTimer.current !== null) {
      window.clearTimeout(collapseTimer.current)
      collapseTimer.current = null
    }
  }, [])
  clearCollapseTimerRef.current = clearCollapseTimer

  const toggle = useCallback(() => {
    setExpanded((prev) => {
      const next = !prev
      if (next) clearCollapseTimer()
      return next
    })
  }, [clearCollapseTimer])

  // 开心事件：勾掉待办、拖文件进岛 → 岛仔开心 1.8s
  const pulseHappy = useCallback(() => {
    setMood('happy')
    window.setTimeout(() => setMood('idle'), 1800)
  }, [])

  // 拖文件落进岛也表扬一下
  const onDonePulse = pulseHappy

  // 待办完成度（展开态右上角 n/m 已完成 + 收起态「还剩 N」共用一份）
  const [todoStats, setTodoStats] = useState<{ done: number; total: number }>({ done: 0, total: 0 })
  // 待办大卡的数据（SPEC-widget-sizes）：今日待办 + 今天的日程，与待办页同一口径。
  // 小卡只用 todoStats，不需要这两个列表。
  const [gridToday, setGridToday] = useState<{ todos: Todo[]; sched: ScheduleItem[] }>({ todos: [], sched: [] })
  const onTodoStats = useCallback((done: number, total: number) => {
    setTodoStats({ done, total })
  }, [])

  // 收起态不渲染 TodoPanel，拿不到它上抛的统计，这里直接问一次主进程现算。
  // 只在「首次挂载」和「每次收回」时算（expanded 初值就是 false，挂载即覆盖），
  // 不挂轮询：收起态没有待办编辑入口，唯一的变动来源是展开态里的操作。
  // 口径必须与 TodoPanel 的 onStats 一致：待办 + 今天的日程（US-033）。
  const refreshTodoStats = useCallback(() => {
    const today = localDayKey()
    void Promise.all([window.island.todosList(), window.island.scheduleList()]).then(([list, sched]) => {
      const day = sched.filter((it) => it.day === today)
      setTodoStats({
        done: list.filter((t) => t.done).length + day.filter((it) => it.done).length,
        total: list.length + day.length
      })
      // 待办大卡的内容源（SPEC-widget-sizes）；顺带刷新不算额外开销（同一批 IPC）
      setGridToday({ todos: list, sched: day })
    })
  }, [])

  useEffect(() => {
    if (!expanded) refreshTodoStats()
  }, [expanded, refreshTodoStats])

  // 回到网格时重算一次：可能刚在待办页勾过任务，大卡不能停在旧数据。
  // 只依赖 view/expanded，不挂轮询。
  useEffect(() => {
    if (expanded && view === 'grid') refreshTodoStats()
  }, [expanded, view, refreshTodoStats])

  // 待办大卡里直接勾选（SPEC-widget-sizes）：与待办页同口径，勾完刷新统计，
  // 收起态「还剩 N」下一次收起时跟着更新。
  const toggleGridTodo = useCallback(
    async (t: Todo) => {
      await window.island.todosToggle(t.id)
      refreshTodoStats()
      if (!t.done) onDonePulse()
    },
    [onDonePulse, refreshTodoStats]
  )
  const toggleGridSched = useCallback(
    async (it: ScheduleItem) => {
      await window.island.scheduleToggle(it.id)
      refreshTodoStats()
      if (!it.done) onDonePulse()
    },
    [onDonePulse, refreshTodoStats]
  )
  /** 大卡列表：今日待办 + 今日日程，未完成在前（与待办页的排序口径一致） */
  const gridBoardItems = useMemo(() => {
    const todos = gridToday.todos.map((t) => ({
      key: `t${t.id}`,
      text: t.text,
      done: t.done,
      toggle: () => void toggleGridTodo(t)
    }))
    const sched = gridToday.sched.map((it) => ({
      key: `s${it.id}`,
      text: it.text,
      done: it.done,
      toggle: () => void toggleGridSched(it)
    }))
    return [...todos, ...sched].sort((a, b) => Number(a.done) - Number(b.done))
  }, [gridToday, toggleGridTodo, toggleGridSched])

  // 导入数据后要求已挂载的待办/日程面板重拉列表（SPEC-data-import）。
  // 用自增 tick 传给面板当 useEffect 依赖，不重挂组件、不丢正在编辑的草稿。
  const [dataTick, setDataTick] = useState(0)
  useEffect(() => {
    return window.island.onDataImported(() => {
      setDataTick((t) => t + 1)
      // 收起态统计也立刻重算（导入可能发生在收起状态）
      refreshTodoStats()
    })
  }, [refreshTodoStats])

  // 通知未读回调（NotifyPanel 上抛）
  const onNotifyUnread = useCallback((n: number) => setNotifyUnread(n), [])

  // 启动时拉一次未读数（美化-01）：收起态铃铛/红点依赖 notifyUnread，但 NotifyPanel 只在
  // 展开态挂载——重启后不拉一次，收起态永远不知道有未读（既有缺口，铃铛改造时补齐）
  useEffect(() => {
    void window.island.notifyList().then((r: NotifyListResult) => setNotifyUnread(r.unread)).catch(() => {})
  }, [])

  // 组件首页置物架/日程两张卡要显示条目数（SPEC-glass-clear）。
  // 这两份状态在各自的面板组件内部，App 拿不到，所以走一次 IPC 拉；
  // 每次展开时刷新一次，够用且不新增常驻订阅。
  const [shelfCount, setShelfCount] = useState(0)
  const [scheduleCount, setScheduleCount] = useState(0)
  // 随手记条数（SPEC-quick-notes）：网格卡右上角数字用；NotePanel 增删时也会实时上抛
  const [noteCount, setNoteCount] = useState(0)
  useEffect(() => {
    void window.island
      .shelfList()
      .then((l) => setShelfCount(l.length))
      .catch(() => {})
    void window.island
      .scheduleList()
      .then((l) => setScheduleCount(l.length))
      .catch(() => {})
    void window.island
      .notesList()
      .then((l) => setNoteCount(l.length))
      .catch(() => {})
    // dataTick：导入备份后（可能含便签）当场刷新网格条数
  }, [expanded, dataTick])

  useEffect(() => clearCollapseTimer, [clearCollapseTimer])

  const onEnter = (): void => {
    hoverRef.current = true
    clearCollapseTimer()
  }

  // SPEC-island-stay-expanded：展开态鼠标移开不收起，只记录 hover 状态。
  const onLeave = (): void => {
    hoverRef.current = false
  }

  // 拖文件悬停在岛上（含收起态）：通知主进程放大窗口，切到置物架页，暂停收回。
  // dragEnter 会在光标每划过一个子元素时冒泡重复触发——必须去重，
  // 否则反复 gotoPage(1) 重挂页面重放淡入动画 = 用户看到的频闪抖动（m02309）
  const onDragEnter = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes('Files')) return
    // 架内拖置物架条目也是 'Files' 拖拽（2026-11-27 改系统拖拽后），但它不是「拖文件进岛」：
    // 不能因此把岛放大、切页、暂停收起——那会让用户拖到一半发现岛在动
    if (shelfDraggingRef.current) return
    e.stopPropagation()
    if (dragActive.current) return
    dragActive.current = true
    window.island.dragHover()
    clearCollapseTimer()
    hoverRef.current = true
    if (!expanded) {
      window.island.setExpanded(true)
      setExpanded(true)
    }
    setPage((p) => (p === 1 ? p : 1))
    setPageAnim((n) => (page === 1 ? n : n + 1))
    // 拖文件进岛直接落置物架：跳过组件网格
    setView(1)
  }

  // 拖动结束（drop 或拖离窗口）复位去重标记，下一次拖入重新生效
  const onDragLeaveRoot = (): void => {
    dragActive.current = false
  }

  // Esc 键收起（展开时），免得非得点空白或移开鼠标
  useEffect(() => {
    if (!expanded) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        // 编辑态下 Esc 只退出编辑，不收起岛（SPEC-widget-sizes）
        if (gridEdit) {
          exitGridEdit()
          return
        }
        // 正在拖组件卡时 Esc 只取消这次拖动，不收起岛（SPEC-widget-drag）
        if (gridDragging.current || gridPress.current !== null) {
          endGridDrag()
          return
        }
        setExpanded(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [expanded, gridEdit])

  // 收起岛或离开网格时退出编辑态：下次展开/回到网格从普通状态开始
  useEffect(() => {
    if (!expanded || view !== 'grid') {
      clearGridHold()
      setGridEdit(false)
      setSizeMenuPage(null)
    }
  }, [expanded, view])

  // 编辑态点网格外面 → 退出（点网格内部和尺寸菜单不退出）
  useEffect(() => {
    if (!gridEdit) return
    const onDown = (e: MouseEvent): void => {
      const el = e.target as Element | null
      if (el?.closest('.widget-grid')) return
      setGridEdit(false)
      setSizeMenuPage(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [gridEdit])

  // 点尺寸菜单外面 → 关菜单，但留在编辑态；再点待办卡本身不关（避免闪一下又打开）
  useEffect(() => {
    if (sizeMenuPage === null) return
    const onDown = (e: MouseEvent): void => {
      const el = e.target as Element | null
      if (el?.closest('.wg-size-pop') || el?.closest('.widget[data-page="0"]')) return
      setSizeMenuPage(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [sizeMenuPage])

  // 翻页函数 flipPage（‹ ›、到头循环）已于 SPEC-island-no-pager 删除：
  // 底部翻页器退出界面，导航统一为「网格 → 组件 → 返回」。

  // 当前页被裁掉时自动跳到第一个保留页（US-032）
  // 2026-11-11 修：原来写 `if (p >= 4) return p`，那是「page 4 = 页面管理面板」时代的豁免——
  // 页面管理搬走后 4 是音乐页，这行会让「用户裁掉音乐页」时仍然停在音乐页。现在音乐页也照常裁。
  useEffect(() => {
    setPage((p) => (enabledPages.includes(p) ? p : (enabledPages[0] ?? 0)))
    // 用户正在看的那一页被裁掉时，视图跟着换到第一个保留页；在网格上则不受影响
    setView((v) => (v === 'grid' || enabledPages.includes(v) ? v : (enabledPages[0] ?? 0)))
  }, [enabledPages])

  // 设置窗口改了偏好（SPEC-settings-shell）→ 岛上立刻跟上。
  // 原来这里是「菜单点页面管理… → 展开岛切到第 5 页」，该页已搬进独立设置窗口；
  // 现在岛只负责接收偏好广播，把勾选/顺序的变化同步过来（不用重启，也不用重新打开面板）。
  useEffect(() => {
    const off = window.island.onPrefsChanged((prefs) => {
      // 皮肤：设置页改完立刻换脸，不走 dirty 判断（它是独立的偏好项）
      if (typeof prefs.petSkin === 'string') setPetSkin(prefs.petSkin)
      // 出现模式：切到独立小窗口后岛里那只立刻消失（宠物窗口由主进程开）
      if (typeof prefs.petMode === 'string') setPetMode(prefs.petMode)
      if (prefs.clockFormat) setClockFormat(prefs.clockFormat)
      if (typeof prefs.desktopLyricEnabled === 'boolean') setDesktopLyricEnabled(prefs.desktopLyricEnabled)
      if (typeof prefs.collapsedLyric === 'boolean') setCollapsedLyricEnabled(prefs.collapsedLyric)
      setIslandTheme(applyIslandTheme(prefs.islandTheme))
      applyIslandClearInk(prefs.islandClearInk)
      // 尺寸表整表覆盖：广播来自已落盘的真实状态（包括「删掉某个键」这种变化）
      widgetSizesDirty.current = true
      setWidgetSizes(normalizeWidgetSizes(prefs.widgetSizes))
      const v = normalizePagesCustom(prefs.pagesCustom)
      if (!v) return
      // 广播来自「已落盘的真实状态」，比本地乐观更新的值更权威，直接覆盖
      pagesCustomDirty.current = true
      setPagesCustom(v)
    })
    return off
  }, [])

  /**
   * 最近一次用户输入的时刻：指针/滚轮与键盘分开记。抓屏会冻主进程约 315ms，
   * 必须挑「用户停手」的时候，详见下面的底图拉取循环。
   */
  const lastInputAtRef = useRef(-1e9)
  const lastKeyAtRef = useRef(-1e9)
  useEffect(() => {
    const touch = (): void => {
      lastInputAtRef.current = performance.now()
    }
    const touchKey = (): void => {
      lastKeyAtRef.current = performance.now()
    }
    // 2026-11-29（SPEC-backdrop-refresh-fast）：不再把 pointermove 算作「正在交互」。
    // 用户盯着岛等底图更新时，鼠标往往就在面板上移动，旧逻辑每动一下就把抓屏推后 2.5s，
    // 实测「背后换成白窗 + 鼠标在岛上每 150ms 移动」6 秒内底图一次都没刷新。
    // 2026-11-29 续：点按/滚轮的静默期 2.5s → 1s（点完岛再挪窗口，不该等 2.5 秒）；
    // 键盘单独保留 2.5s——打字中途抓屏会冻 315ms，输入会顿一下。
    const types = ['pointerdown', 'wheel'] as const
    for (const t of types) window.addEventListener(t, touch, { passive: true })
    window.addEventListener('keydown', touchKey, { passive: true })
    return () => {
      for (const t of types) window.removeEventListener(t, touch)
      window.removeEventListener('keydown', touchKey)
    }
  }, [])

  /**
   * 真透视（SPEC-island-themes 第二轮）：定期向主进程要「岛背后那块桌面」当底图。
   *
   * 2026-11-28（SPEC-backdrop-capture-idle）改节奏：实测 `desktopCapturer.getSources`
   * 每次阻塞主进程 **约 300ms**（与缩略图大小无关），阻塞期间浏览器进程不提交帧——
   * CDP 逐帧实测，旧版展开态每 1.5s 拉一次，屏幕上每次冻 320~365ms；mono 主题（不抓屏）
   * 同一套操作全程 60fps、零空档。用户看到的「界面缩放还是卡」就是这一下。
   * 现在改成空闲档：用户最近 2.5s 没有输入才抓，展开态成功后 8s、收起态 20s 一次，
   * 失败 1.5s 重试。底图只是模糊色块，晚几秒完全看不出；动画期间则一次都不抓。
   * 换主题（纯黑极简是实心块面）或岛被全屏避让时立刻停，顺手把图清掉，不留后台开销。
   * 抓不到（远程桌面、驱动异常）就保持上一张；一张都没有时退回静态 veil，不影响可用性。
   *
   * 2026-11-25：两套玻璃都抓。深色玻璃（glass-dark）从实心黑改成透明玻璃后，
   * 同样需要桌面模糊底图才有质感；纯黑极简（mono）保持不抓、不依赖底图。
   */
  // 只有「要不要底图」这一个条件。玻璃主题之间互切**不重建流**（2026-11-29 用户报
  // 「切到透明皮肤会先保留上一款的特征」——旧实现按 islandTheme 重建，停流的瞬间
  // 旧视频变黑帧，canvas 被涂黑约 1s；其实三套玻璃共用同一条流，根本不用重建）。
  const needsBackdrop = islandTheme !== 'mono'
  useEffect(() => {
    // 亮色乳白玻璃、暗色玻璃、透明玻璃都靠真透视底图（后两者本体染色少，全靠它出质感）；
    // 纯黑极简是不透明块面，不抓屏。
    // 避让隐藏**不重建流**：由下面单独的 effect 把帧率降到 5fps，恢复显示提回 30fps。
    if (!needsBackdrop) {
      liveStreamRef.current?.getTracks().forEach((t) => t.stop())
      liveStreamRef.current = null
      liveVideoRef.current = null
      setLiveActive(false)
      setBackdrop(null)
      setBackdropLit(0)
      // 注意：不清 canvasReady。canvas 保留最后一帧（JSX 里 mono 下隐藏），
      // 切回玻璃时先把这帧显示出来，观感立刻就是透明玻璃，新流几帧后再更新颜色。
      return
    }
    let alive = true
    let timer: number | undefined
    /**
     * 按底图平均亮度算「亮背景加深」系数（0=暗桌面，1=很亮）。
     * 2026-11-25 用户反馈：背后换成白色应用时整块岛透得发白、白字看不清。
     * 苹果液态玻璃的做法是材质随背后明暗自适应，这里用同一思路：
     * 把底图缩到 8×8 一次算完平均亮度，交给 CSS 的 `--island-lit` 决定 veil 压多暗。
     * 只在拿到新底图时算一次，开销可忽略；算失败就保持上一档，不影响玻璃显示。
     */
    const measure = (url: string): void => {
      const img = new Image()
      img.onload = () => {
        if (!alive) return
        try {
          const c = document.createElement('canvas')
          c.width = 8
          c.height = 8
          const ctx = c.getContext('2d')
          if (!ctx) return
          ctx.drawImage(img, 0, 0, 8, 8)
          const d = ctx.getImageData(0, 0, 8, 8).data
          // 取 75 分位而不是平均值：背景半白半黑时平均值只有 0.5、判不出问题，
          // 而只要有一块亮背景压在岛下面，白字就已经开始难读了。
          const lums: number[] = []
          for (let i = 0; i < d.length; i += 4) lums.push(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2])
          lums.sort((a, b) => a - b)
          const lum = lums[Math.floor(lums.length * 0.75)] / 255
          // 0.30 以下算暗背景（不加深）；0.75 以上顶到满档
          setBackdropLit(Math.min(1, Math.max(0, (lum - 0.3) / 0.45)))
        } catch {
          /* 读像素失败就沿用上一档，不影响可用性 */
        }
      }
      img.src = url
    }
    /**
     * 拉一次底图；返回是否拿到（没拿到就早点重试——启动初期窗口还没 show 时会返回 null）。
     * IPC 外包 4s 超时（SPEC-backdrop-no-freeze）：主进程抓屏若挂死，这个 Promise 永不落地，
     * 下面的循环就再也排不出下一拍，底图会永久停在旧帧——用户看到的「等了很久还是蓝的」。
     */
    const pull = (): Promise<boolean> => {
      if (document.hidden) return Promise.resolve(false)
      return new Promise<string | null>((resolve) => {
        const t = window.setTimeout(() => resolve(null), 4000)
        window.island.islandBackdrop().then(
          (url) => {
            window.clearTimeout(t)
            resolve(url)
          },
          () => {
            window.clearTimeout(t)
            resolve(null)
          }
        )
      })
        .then((url) => {
          if (alive && url) {
            setBackdrop({ url, open: expandedRef.current })
            measure(url)
          }
          return !!url
        })
        .catch(() => false) // 失败静默：底图是锦上添花，不能因此报错或弹窗
    }
    // ---- 快照轮询（兜底路径）----
    // 用户停手才抓：抓一次主进程冻约 315ms（2026-11-29 实测 312~320ms），动画/交互期间不许碰。
    // 2026-11-29（SPEC-backdrop-refresh-fast）：用户反馈「透明变化太慢」——换一个窗口到岛背后，
    // 原节奏要等 8s（展开）/ 20s（收起）才刷新。随后用户要求「不想要延迟」，展开态再压到
    // **成功后 0.4s** 再抓：一轮约 0.72s（含抓屏 315ms），背景变化后 0.3~0.7s 就能看到。
    // 收起态保持 2s：小胶囊里岛仔在呼吸，抓屏越勤、卡顿感越明显，而胶囊玻璃只有一条。
    // 不按 hover 暂停：用户盯着岛等它变的时候，鼠标往往就在岛上，暂停反而让「太慢」复现。
    // 展开/收起/切页动画仍由主进程的补间闸门拒绝，不受影响。
    // 只有持续流建立失败（或中途 ended）时才启动它（SPEC-backdrop-live-stream）。
    let snapshotStarted = false
    const startSnapshot = (): void => {
      if (snapshotStarted) return
      snapshotStarted = true
      const POINTER_QUIET_MS = 1000
      const KEY_QUIET_MS = 2500
      const RETRY_MS = 300
      const tick = (): void => {
        const now = performance.now()
        const quietLeft = Math.max(
          POINTER_QUIET_MS - (now - lastInputAtRef.current),
          KEY_QUIET_MS - (now - lastKeyAtRef.current)
        )
        if (document.hidden || quietLeft > 0) {
          // 隐藏（避让/摸边未显示）期间也要短间隔探：一显示就抓，别等 1 秒以上
          timer = window.setTimeout(tick, document.hidden ? RETRY_MS : Math.min(RETRY_MS, quietLeft))
          return
        }
        void pull().then((ok) => {
          if (!alive) return
          // 失败多半是主进程「刚变过窗口尺寸」的闸门挡住了：很快重试，别等 1.5 秒
          timer = window.setTimeout(tick, ok ? (expandedRef.current ? 400 : 2000) : RETRY_MS)
        })
      }
      // 2026-11-29：原来这里等 1.2s（展开）/ 3s（收起）才抓第一拍。避让模式下岛是
      // 「摸边显示几秒就回隐」，每次重新显示都从 0 开始等，加上主进程 1s 尺寸闸门，
      // 展开后能有近 3 秒显示的是收起态那条窄图拉满（用户看到的「整块蓝」就是这么来的）。
      // 现在立刻试第一拍：动画期间由主进程闸门拒绝，被拒 300ms 后马上再试。
      timer = window.setTimeout(tick, 120)
      snapshotKickRef.current = () => {
        if (timer) window.clearTimeout(timer)
        tick()
      }
    }
    // ---- 优先持续抓屏流（SPEC-backdrop-live-stream，2026-11-29）----
    // 快照地板 0.72s，用户要求「无延迟」。视频流每帧都有，展开/换背景都是 1 帧内跟上。
    void (async () => {
      try {
        const src = await window.island.captureSource()
        if (!alive) return
        if (!src) throw new Error('no capture source')
        const physW = Math.max(64, Math.round(src.displayBounds.width * src.scaleFactor))
        const physH = Math.max(64, Math.round(src.displayBounds.height * src.scaleFactor))
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          // Electron 的桌面捕获走旧版 mandatory 约束；TS 的 MediaTrackConstraints 没这个字段
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: src.sourceId,
              maxWidth: physW,
              maxHeight: physH,
              maxFrameRate: 30
            }
          } as unknown as MediaTrackConstraints
        })
        if (!alive) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        const v = document.createElement('video')
        v.muted = true
        v.srcObject = stream
        await v.play()
        if (!alive) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        liveStreamRef.current = stream
        liveVideoRef.current = v
        liveMetaRef.current = { scaleFactor: src.scaleFactor, displayBounds: src.displayBounds }
        // 流中途被系统掐断（换屏/驱动重置/用户结束共享）：别让画面停在旧帧
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (!alive) return
          setLiveActive(false)
          setCanvasReady(false)
          startSnapshot()
        })
        setBackdrop(null)
        setLiveActive(true)
        setLiveGen((g) => g + 1)
      } catch {
        // 系统拒绝/远程桌面/旧驱动：退回快照轮询，功能不退化
        if (!alive) return
        setLiveActive(false)
        setCanvasReady(false)
        startSnapshot()
      }
    })()
    return () => {
      alive = false
      if (timer) window.clearTimeout(timer)
      snapshotKickRef.current = null
      liveStreamRef.current?.getTracks().forEach((t) => t.stop())
      liveStreamRef.current = null
      liveVideoRef.current = null
    }
  }, [needsBackdrop])

  /**
   * 避让隐藏时把持续流降到 5fps（保留最近一帧、省 CPU/GPU），恢复显示再提回 30fps。
   * 不 stop track：stop 之后重建要走主进程 getSources（约 300ms 阻塞），
   * 摸边显示的头半秒就只能看到旧颜色。
   */
  useEffect(() => {
    if (!liveActive) return
    const track = liveStreamRef.current?.getVideoTracks()[0]
    if (!track) return
    void track
      .applyConstraints({ frameRate: avoidHidden ? 5 : 30 })
      .catch(() => {
        /* 老驱动不支持动态改帧率就维持现状，不影响功能 */
      })
  }, [avoidHidden, liveActive, liveGen])

  /**
   * 持续抓屏流的绘制循环（SPEC-backdrop-live-stream）。
   * 每来一个新视频帧：只取窗口左右各 1 列的屏幕像素，按行 smoothstep 横向插值填满小画布。
   * 岛自身永远不会进底图（采的是窗口外侧的列），所以不会自捕获变暗。
   * 画布固定 128×128，交给 CSS 放大 + blur(26px)，再高的分辨率也看不出来。
   */
  useEffect(() => {
    if (!liveActive) return
    const canvas = liveCanvasRef.current
    const video = liveVideoRef.current
    const meta = liveMetaRef.current
    if (!canvas || !video || !meta) return
    let alive = true
    const W = 128
    const H = 128
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')
    const cols = document.createElement('canvas')
    cols.width = 2
    cols.height = H
    const cctx = cols.getContext('2d')
    if (!ctx || !cctx) return
    const img = ctx.createImageData(W, H)
    const litCanvas = document.createElement('canvas')
    litCanvas.width = 8
    litCanvas.height = 8
    const litCtx = litCanvas.getContext('2d')
    let frames = 0
    let readyOnce = false
    const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
    const draw = (): void => {
      if (!alive || video.readyState < 2 || !video.videoWidth) return
      // window.screenX / outerWidth 与 displayBounds 都是 DIP（CSS 像素），video 是物理像素。
      // 所以「视频 px / DIP」= videoWidth / displayBounds.width，不能再乘 scaleFactor
      // （旧写法把它算进分母，在 100% 时恰好等于 1，非 100% 缩放会把采样列算到岛左侧很远处；
      //  2026-11-29 补验时用 --force-device-scale-factor=1.5 实测确认）。
      const dipW = meta.displayBounds.width || 1
      const dipH = meta.displayBounds.height || 1
      const kx = video.videoWidth / dipW
      const ky = video.videoHeight / dipH
      const winX = (window.screenX - meta.displayBounds.x) * kx
      const winY = (window.screenY - meta.displayBounds.y) * ky
      const winW = window.outerWidth * kx
      const winH = window.outerHeight * ky
      const vw = video.videoWidth
      const vh = video.videoHeight
      // 左右各取窗口外 1 列（再往外 1px 避开窗口圆角的抗锯齿）
      const leftX = clamp(Math.round(winX) - 2, 0, vw - 1)
      const rightX = clamp(Math.round(winX + winW) + 1, 0, vw - 1)
      const topY = clamp(Math.round(winY), 0, vh - 1)
      const hY = clamp(Math.round(winH), 1, vh - topY)
      cctx.clearRect(0, 0, 2, H)
      cctx.drawImage(video, leftX, topY, 1, hY, 0, 0, 1, H)
      cctx.drawImage(video, rightX, topY, 1, hY, 1, 0, 1, H)
      const px = cctx.getImageData(0, 0, 2, H).data
      const d = img.data
      for (let y = 0; y < H; y++) {
        // cols 是 2 宽 × H 高：每行 8 字节，左列在 x=0、右列在 x=1。
        // 下方插值时 W×H 输出画布每行是 W*4 字节，别和这里的行距混了。
        const li = y * 8
        const ri = y * 8 + 4
        const l0 = px[li]
        const l1 = px[li + 1]
        const l2 = px[li + 2]
        const r0 = px[ri]
        const r1 = px[ri + 1]
        const r2 = px[ri + 2]
        for (let x = 0; x < W; x++) {
          const t0 = x / (W - 1)
          const t = t0 * t0 * (3 - 2 * t0)
          const o = (y * W + x) * 4
          d[o] = l0 + (r0 - l0) * t
          d[o + 1] = l1 + (r1 - l1) * t
          d[o + 2] = l2 + (r2 - l2) * t
          d[o + 3] = 255
        }
      }
      ctx.putImageData(img, 0, 0)
      if (!readyOnce) {
        readyOnce = true
        setCanvasReady(true)
      }
      // 亮背景加深系数：每约 0.5s 算一次，和快照路径同一个 75 分位口径
      if (++frames % 15 === 0 && litCtx) {
        try {
          litCtx.drawImage(canvas, 0, 0, 8, 8)
          const ld = litCtx.getImageData(0, 0, 8, 8).data
          const lums: number[] = []
          for (let i = 0; i < ld.length; i += 4) lums.push(0.2126 * ld[i] + 0.7152 * ld[i + 1] + 0.0722 * ld[i + 2])
          lums.sort((a, b) => a - b)
          const lum = lums[Math.floor(lums.length * 0.75)] / 255
          setBackdropLit(Math.min(1, Math.max(0, (lum - 0.3) / 0.45)))
        } catch {
          /* 读不到就沿用上一档 */
        }
      }
    }
    const vv = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number
    }
    let raf = 0
    if (typeof vv.requestVideoFrameCallback === 'function') {
      // 先画一帧：静态桌面上可能很久没有新帧，只等 rVFC 会让画布空着
      draw()
      const tick = (): void => {
        if (!alive) return
        draw()
        vv.requestVideoFrameCallback!(tick)
      }
      vv.requestVideoFrameCallback(tick)
    } else {
      let last = 0
      const tick = (t: number): void => {
        if (!alive) return
        if (t - last >= 30) {
          last = t
          draw()
        }
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    }
    return () => {
      alive = false
      if (raf) cancelAnimationFrame(raf)
    }
  }, [liveActive, liveGen])

  /**
   * 兜底快照路径下，展开/收起会改变「一拍多久」：收起态等到 2s 才抓下一拍，
   * 展开后不该再等满 2s。这里在形态切换后踢一脚，立刻重排一拍（补间 220ms 后再踢，
   * 免得被主进程的动画闸门连续拒绝）。持续流路径下 kick 是空的，什么也不做。
   */
  useEffect(() => {
    if (liveActive) return
    const kick = snapshotKickRef.current
    if (!kick) return
    const t = window.setTimeout(kick, 260)
    return () => window.clearTimeout(t)
  }, [expanded, liveActive])

  // 切页淡入：换页时给面板体一个短动画类
  const [pageAnim, setPageAnim] = useState(0)
  // 切页时把「新页显示」推迟到窗口尺寸落定之后（SPEC-switch-size-sync，2026-11-24）。
  //
  // 问题：切页那一刻 .island 立刻变成新页尺寸（max-content，没有 CSS 过渡），而窗口要靠
  // ResizeObserver 上报才跟，上报还有 80ms 去抖 —— 中间 67~93ms（弱机 200~400ms）里岛比窗口大，
  // 被窗口裁掉，用户看到的就是「UI 乱了」。
  // 做法：pageAnim 变化时在 layout 阶段量出新页尺寸、立即上报，主进程改完窗口回执后才让新页淡入；
  // 回执 300ms 未到则兜底显示，绝不卡空白。useLayoutEffect 里 setState 会在本帧绘制前完成，
  // 所以新页内容不会闪一帧。
  const [pageReady, setPageReady] = useState(true)
  // 切页瞬间临时关掉岛的宽高过渡（2026-11-24 快速点击卡顿）。
  // 窗口是用 setBounds 一次性跳到新尺寸的，而岛自带 220ms 过渡：收缩方向上岛比窗口大，
  // 会被窗口裁掉直到过渡结束；同时 layout 阶段 getBoundingClientRect 量到的是过渡起点值，
  // 上报给主进程的窗口尺寸也跟着错。切页时快照到位、120ms 后移除；尺寸已稳定，移除不再触发过渡。
  const [navSnap, setNavSnap] = useState(false)
  const navSnapTimer = useRef<number | null>(null)
  const beginNavSnap = useCallback(() => {
    // 展开动画本身要靠过渡同步主进程补间，收起态进来时不关；样式也只对 .expanded 生效
    if (!expandedRef.current) return
    // 入场缩放会让切页时的 getBoundingClientRect 偏小（窗口会被报小），导航一开始就收掉它
    setEntrance(null)
    setNavSnap(true)
    if (navSnapTimer.current !== null) window.clearTimeout(navSnapTimer.current)
    navSnapTimer.current = window.setTimeout(() => {
      navSnapTimer.current = null
      setNavSnap(false)
    }, 120)
  }, [])
  useEffect(
    () => () => {
      if (navSnapTimer.current !== null) window.clearTimeout(navSnapTimer.current)
    },
    []
  )
  // 用 page 而不是 pageAnim 当触发条件：铃铛、拖文件等直达入口会直接 setPage，
  // 不一定 bump pageAnim —— 只盯 pageAnim 会漏掉这些路径（2026-11-24 用户反馈）。
  // 底部翻页器及 flipPage 已按 SPEC-island-no-pager 移除，网格进页走 openPageFromGrid。
  const lastPageSeen = useRef(page)
  useLayoutEffect(() => {
    if (lastPageSeen.current === page) return
    lastPageSeen.current = page
    if (!expandedRef.current) {
      setPageReady(true)
      return
    }
    const r = islandRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0 || r.height <= 0) {
      setPageReady(true)
      return
    }
    const w = Math.ceil(r.width)
    const h = Math.ceil(r.height)
    pageSizeCache.current[page] = { w, h }
    // 新页没比当前窗口大（切到更小/同大的页）：岛完全在窗口内，怎么都不会被裁，
    // 不用等回执，直接显示 —— 把「内容先消失一下」的闪降到零。
    // 「当前窗口」要把刚上报、还没被主进程执行的目标尺寸算进来（intendedWinSize），
    // 否则 primeWindowSize 明明已经要求扩窗，这里还会把目标页当放不下、白等一次回执。
    const availW = Math.max(window.innerWidth, intendedWinSize.current?.w ?? 0)
    const availH = Math.max(window.innerHeight, intendedWinSize.current?.h ?? 0)
    const fits = w <= availW + 1 && h <= availH + 1
    if (fits) {
      intendedWinSize.current = { w, h }
      void reportExpandedSize(w, h)
      setPageReady(true)
      return
    }
    intendedWinSize.current = { w, h }
    setPageReady(false)
    let alive = true
    const fallback = window.setTimeout(() => {
      if (alive) setPageReady(true)
    }, 300)
    const reveal = (): void => {
      if (!alive) return
      window.clearTimeout(fallback)
      setPageReady(true)
    }
    // DOM 已是新页，这里读到的是新页尺寸（会强制结算一次布局）
    void reportExpandedSize(w, h).finally(reveal)
    return () => {
      alive = false
      window.clearTimeout(fallback)
    }
  }, [page, reportExpandedSize])
  // 回到网格：网格 362 比多数页高，先按缓存把窗口扩好，再切视图 —— 否则网格会先被
  // 小窗口裁掉底部，等 80ms 去抖的 ResizeObserver 上报后才补上（实测约 100ms）。
  useLayoutEffect(() => {
    if (view !== 'grid' || !expandedRef.current) return
    const r = islandRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0 || r.height <= 0) return
    const w = Math.ceil(r.width)
    const h = Math.ceil(r.height)
    gridSizeCache.current = { w, h }
    // 从展开的歌词面板返回：这一刻岛显示的是网格 CSS 尺寸（255 宽），但窗口还应该是
    // 宽页的 402。若在这里立刻上报，窗口会先缩到 255 再被尺寸补间撑回 402，闪一帧裁切。
    // 尺寸补间自己会先记下网格尺寸、结束后再落窗口（morphIslandSize / [view] effect）。
    if (zoomFromLyricRef.current) return
    intendedWinSize.current = { w, h }
    void reportExpandedSize(w, h)
  }, [view, reportExpandedSize])
  const gotoPage = useCallback(
    (i: number) => {
      beginNavSnap()
      primeWindowSize(i)
      setPage(i)
      setPageAnim((n) => n + 1)
      setView(i)
    },
    [beginNavSnap, primeWindowSize]
  )

  // 组件网格 → 功能页（SPEC-island-widget-grid）：点组件时记下它的屏幕矩形，
  // view 变化后的 layout effect 用它做缩放放大。铃铛、拖文件等直达入口没有起点，不播缩放。
  const openPageFromGrid = useCallback(
    (i: number, el: HTMLElement) => {
      zoomFromRef.current = el.getBoundingClientRect()
      beginNavSnap()
      primeWindowSize(i)
      setPage(i)
      setPageAnim((n) => n + 1)
      setView(i)
    },
    [beginNavSnap, primeWindowSize]
  )

  // 功能页 → 组件网格：反方向，起点是当前页面内容区域
  const backToGrid = useCallback(() => {
    const fromLyric = lyricPanelOpen
    zoomFromRef.current = pageFadeRef.current?.getBoundingClientRect() ?? null
    zoomFromLyricRef.current = fromLyric
    const enterGrid = (): void => {
      beginNavSnap()
      setView('grid')
    }
    if (fromLyric) {
      // 宽页返回：窗口先不缩，等岛自己收窄到网格尺寸后再落窗口（morphIslandSize）。
      // 这里只记下岛当前（宽页）的尺寸作为补间起点。
      const r = islandRef.current?.getBoundingClientRect()
      morphStartRef.current = r ? { w: r.width, h: r.height } : null
      enterGrid()
      return
    }
    morphStartRef.current = null
    const grid = gridSizeCache.current
    growWindowTo(grid)
    // 收缩方向要先收窗口、再切视图（2026-11-28，用户报「下黑边」）。
    // 岛在切视图那一帧就跳到网格的 271.5，窗口却要等这次上报 + 主进程 setBounds 才从
    // 随手记页的 285 收到 272；中间窗口底部露出约 13px 透明带，深色桌面上就是一条黑边，
    // 主进程被抓屏/重合成卡住时能持续几百毫秒。随手记页的可操作内容到 269 为止，
    // 先收窗口只会裁掉底部内边距，看不见内容跳动。变大方向仍由上面的 growWindowTo 先扩。
    if (grid && (grid.w < window.innerWidth - 2 || grid.h < window.innerHeight - 2)) {
      intendedWinSize.current = grid
      void reportExpandedSize(grid.w, grid.h).then(enterGrid, enterGrid)
      return
    }
    enterGrid()
  }, [beginNavSnap, growWindowTo, lyricPanelOpen, reportExpandedSize])

  /* ---------- 组件网格拖动换位（SPEC-widget-drag，2026-11-27） ----------
     用户原话「按着它的时候鼠标可以拖动」：**按下就能拖**，不需要先按住等 350ms。
     按下后移动超过 GRID_DRAG_SLOP 就起拖；不移动直接松手 = 点击打开组件。
     （旧版是「长按 350ms 才起拖，且按住期间移动会取消长按」，等于必须先按住不动，
     用户反馈这个不符合直觉。）

     视觉按 iOS 主屏：被拖的卡浮在光标下，其余卡实时滑开让位，松手前就看到最终位置。
     实现是「只动 transform、不动 DOM 顺序」：
     - 被拖那张：translate = 光标位移（留在自己槽位里，视觉上飘起来）
     - 其余每张：translate = 新槽位 − 原槽位（CSS 过渡负责滑动）

     **性能**：整段拖动不碰 React state，全部直接写 element.style.transform。
     为什么必须这样：App.tsx 是 4600 行的大组件，时钟每秒 setNow 会让整棵树重渲染；
     拖动时若每帧 setState，125Hz 鼠标下就是每秒上百次全树重渲染 + 布局，必卡。
     这里用 rAF 把同一帧内的多次 pointermove 合并成一次写 DOM，读布局只在起拖时做一次
     （快照 rects/offsets），拖动全程零布局读取——避免每帧强制重排。 */
  /** 拖动中的渲染态：只用来给网格加 .wg-reflow 类（起拖/结束各变一次，不随移动变化） */
  const [dragPage, setDragPage] = useState<number | null>(null)
  /** 待清除内联 transform 的卡片（松手后由 layout effect 清，避免闪回一帧） */
  const pendingDragClear = useRef<HTMLElement[] | null>(null)

  // 松手后：DOM 已按新顺序重排、尚未绘制时清掉拖动残留的 transform 与类。
  // 依赖 pagesCustom.pages 是为了「新顺序生效的那次渲染」一定跑到这里；
  // dragPage 变 null 的那次也会跑（没换位、只取消了拖动的情况）。
  useLayoutEffect(() => {
    const cards = pendingDragClear.current
    if (!cards) return
    pendingDragClear.current = null
    for (const el of cards) {
      el.style.transform = ''
      el.classList.remove('wg-dragging')
      el.classList.remove('wg-target')
    }
  }, [pagesCustom.pages, dragPage])

  /**
   * 吞掉拖动结束后紧随的那次 click。
   *
   * 为什么按时间窗口而不是「吞一次就清」或「0ms 后清」：
   * - 拖到窗口外松手时浏览器**不派发** click，标记若一直留着会误吞下一次正常点击；
   * - Esc 取消时浏览器要等 pointerup 才合成 click，实测晚了 317ms（2026-11-27 探针），
   *   0ms 复位根本盖不住。
   * 所以给一个 500ms 的窗口：窗口内第一次 click 被吞（那正是拖动的残留），
   * 超时自动失效。500ms 远小于「用户拖完再点另一张卡」的间隔，不会误伤。
   */
  const swallowNextClick = (): void => {
    gridSwallowClick.current = true
    if (gridSwallowTimer.current !== null) window.clearTimeout(gridSwallowTimer.current)
    gridSwallowTimer.current = window.setTimeout(() => {
      gridSwallowClick.current = false
      gridSwallowTimer.current = null
    }, 500)
  }

  /* ---------- 组件编辑态与尺寸（SPEC-widget-sizes，2026-11-29） ---------- */

  /** 清掉长按计时器（松手、起拖、退出编辑都要清，避免迟到的定时器把人拽进编辑态） */
  const clearGridHold = (): void => {
    if (gridHoldTimer.current !== null) {
      window.clearTimeout(gridHoldTimer.current)
      gridHoldTimer.current = null
    }
  }

  /** 退出编辑态并关掉尺寸菜单 */
  const exitGridEdit = (): void => {
    clearGridHold()
    setGridEdit(false)
    setSizeMenuPage(null)
  }

  /** 进入编辑态。这次松手会被吞掉，不会顺带打开组件页。 */
  const enterGridEdit = (): void => {
    clearGridHold()
    setGridEdit(true)
    setSizeMenuPage(null)
    swallowNextClick()
  }

  /**
   * 改某张卡的尺寸：写本地 state（立即重排）+ 落盘。
   * 选回 sm 时删除键，prefs 里不留默认值；主进程的整表替换会把空表字段删掉。
   */
  const applyWidgetSize = (page: number, size: WidgetSize): void => {
    const key = String(page)
    const next: WidgetSizes = { ...widgetSizes }
    if (size === 'sm') delete next[key]
    else next[key] = size
    widgetSizesDirty.current = true
    setWidgetSizes(next)
    setSizeMenuPage(null)
    window.island.prefsSet({ widgetSizes: next }).catch(() => {
      /* 写失败下次打开还是旧尺寸，不打扰用户 */
    })
  }

  /** 把拖动会话的视觉状态写进 DOM（不触发 React 渲染） */
  const paintGridDrag = (d: GridDragSession): void => {
    const dx = (d.lastX - d.originX) / ZOOM
    // 混排时网格会滚动：内容向上移动多少，被拖的卡就要往下补多少，才会一直贴在光标下
    const scrollDy = d.body ? d.body.scrollTop - d.scrollTop0 : 0
    const dy = (d.lastY - d.originY + scrollDy) / ZOOM
    if (d.mixed) {
      // 中/大卡混排时没法用「transform 让位」预览（每张卡占的格子数不同，
      // 最终布局要靠 grid 重新排）。降级为：只有被拖的卡跟手，落点卡描边高亮，
      // 松手时按落点卡的顺序重排（见 onWidgetPointerUp）。性能路径不变：仍不碰 React。
      for (let slotIndex = 0; slotIndex < d.cards.length; slotIndex++) {
        const el = d.cards[slotIndex]
        if (!el) continue
        el.classList.remove('wg-target')
        if (d.pages[slotIndex] === d.page) {
          el.classList.add('wg-dragging')
          el.style.transform = `translate(${dx}px, ${dy}px) scale(1.04)`
        } else {
          el.classList.remove('wg-dragging')
          el.style.transform = ''
        }
      }
      const target = d.cards[d.slot]
      if (target && d.pages[d.slot] !== d.page) target.classList.add('wg-target')
      return
    }
    const preview = gridPreviewOrder(d.pages, d.page, d.slot)
    for (let slotIndex = 0; slotIndex < d.cards.length; slotIndex++) {
      const el = d.cards[slotIndex]
      if (!el) continue
      const pageId = d.pages[slotIndex]
      if (pageId === d.page) {
        // 被拖的卡：跟手 + 抬起。.wg-dragging 直接挂到 DOM 上（JSX 不再管这个类）
        el.classList.add('wg-dragging')
        el.style.transform = `translate(${dx}px, ${dy}px) scale(1.04)`
        continue
      }
      el.classList.remove('wg-dragging')
      const to = preview.indexOf(pageId)
      const from = d.offsets[slotIndex]
      const target = to >= 0 ? d.offsets[to] : undefined
      el.style.transform =
        target && from && to !== slotIndex ? `translate(${target.x - from.x}px, ${target.y - from.y}px)` : ''
    }
  }

  /**
   * 光标落在第几个槽位（用起拖快照，槽位全程不动 → 结果稳定，不震荡）。
   * 自动滚动后内容相对视口上移了 (scrollTop - scrollTop0) 个 layout px（视觉 px 要乘 zoom），
   * 把光标坐标补回去再和快照比——**不重新量 DOM**：被拖卡带着 transform，
   * 量出来的矩形是「跟手后的位置」，会把落点算到它自己身上。
   */
  const slotAt = (d: GridDragSession, x: number, y: number): number | null => {
    const scrollShift = d.body ? (d.body.scrollTop - d.scrollTop0) * ZOOM : 0
    const sy = y + scrollShift
    const br = d.bodyRect
    // 上下边缘吸附（2026-11-29 反馈）：混排时指针进入上下边缘带就直接落到最前 / 最后，
    // 不必先对准第一张 / 最后一张卡（用户原话「组件变大后…选中了第二个就拖不上去」）。
    // 只在混排生效：全小卡每张都在原位、hover 哪张就是哪张，保持原手感，避免 4↔5 误落。
    if (d.mixed && br && d.rects.length > 0 && x >= br.left && x <= br.right) {
      const edge = GRID_EDGE_INSERT * ZOOM
      if (y <= br.top + edge) return 0
      if (y >= br.bottom - edge) return d.rects.length - 1
    }
    let nearest = -1
    let nearestD = Infinity
    for (let i = 0; i < d.rects.length; i++) {
      const r = d.rects[i]
      if (x >= r.left && x <= r.right && sy >= r.top && sy <= r.bottom) return i
      // 落点落在卡片间 10px 空隙或最后一张卡下方的空白时，就近吸附到最近的卡：
      // 否则松手会「什么都没换」，用户观感就是拖不动（2026-11-29 反馈）。
      // 吸附只在滚动容器内生效，拖到页头/岛外仍按取消处理。
      const dx = x - (r.left + r.right) / 2
      const dy = sy - (r.top + r.bottom) / 2
      const dist = dx * dx + dy * dy
      if (dist < nearestD) {
        nearestD = dist
        nearest = i
      }
    }
    if (br && nearest >= 0 && x >= br.left && x <= br.right && y >= br.top && y <= br.bottom) return nearest
    return null
  }

  /**
   * 混排拖动时，光标停在网格上下边缘就持续自动滚动（SPEC-widget-sizes）。
   * 全小卡时网格没有可滚内容，不会进入这条路径。
   *
   * 滚动上限用起拖快照 `maxScroll0`，**不能**用实时 scrollHeight：被拖卡的
   * transform 会把内容撑高，拖得越远可滚范围越大，形成「越滚越能滚」的无限下坠。
   * 落点判断也沿用快照矩形 + scrollTop 偏移（见 slotAt），不在滚动后重量 DOM。
   */
  const scheduleAutoScroll = (d: GridDragSession): void => {
    if (!d.mixed || !d.body || d.autoRaf) return
    d.autoRaf = requestAnimationFrame(() => {
      d.autoRaf = 0
      if (gridDrag.current !== d || !d.body) return
      const r = d.body.getBoundingClientRect()
      const edge = 28 * ZOOM
      let step = 0
      if (d.lastY < r.top + edge) step = -10
      else if (d.lastY > r.bottom - edge) step = 10
      if (!step) return
      const before = d.body.scrollTop
      const next = Math.max(0, Math.min(d.maxScroll0, before + step))
      if (next === before) return
      d.body.scrollTop = next
      const s = slotAt(d, d.lastX, d.lastY)
      if (s !== null) d.slot = s
      paintGridDrag(d)
      scheduleAutoScroll(d)
    })
  }

  /**
   * 结束拖动：撤销所有内联 transform、清会话。返回会话供调用方落盘。
   *
   * **为什么不在 setPagesCustom 之前同步清 transform**：那样会闪一帧。
   * React 的重排是异步的——先清位移 → 卡片按**旧**顺序回到原槽位（第 1 帧闪回），
   * 下一帧 React 才按新顺序重排（第 2 帧再跳过去）。用户看到的是「松手后卡片弹一下」。
   * 所以这里只把待清清单记下，交给下面的 useLayoutEffect：它在 DOM 已按新顺序重排、
   * 但还没绘制的那一刻清掉位移，两帧合一帧，视觉上就是从光标位置直接落到新槽位。
   */
  const endGridDrag = (): GridDragSession | null => {
    const d = gridDrag.current
    gridDrag.current = null
    gridDragging.current = false
    gridPress.current = null
    clearGridHold()
    if (d) {
      if (d.raf) cancelAnimationFrame(d.raf)
      if (d.autoRaf) cancelAnimationFrame(d.autoRaf)
      pendingDragClear.current = d.cards
      // 只要真的拖过，紧随的 click 一律吞掉——包括 Esc 取消、pointercancel 这两条
      // 不走 onWidgetPointerUp 的路径。否则「Esc 取消拖动」松手会把组件页打开
      // （2026-11-27 边界探针发现）。
      swallowNextClick()
      // 摘掉让位过渡类（这一次 setState 会和 setPagesCustom 合并成同一次渲染）
      setDragPage(null)
    }
    return d
  }

  const onWidgetPointerDown = (i: number) => (e: React.PointerEvent<HTMLElement>): void => {
    if (e.button !== 0) return
    gridPress.current = { x: e.clientX, y: e.clientY, id: e.pointerId, page: i }
    gridDragging.current = false
    // 长按不动 350ms 进入编辑态（SPEC-widget-sizes）。移动超过阈值会在 move 里清掉它。
    if (!gridEdit) {
      clearGridHold()
      gridHoldTimer.current = window.setTimeout(() => {
        gridHoldTimer.current = null
        enterGridEdit()
      }, GRID_HOLD_MS)
    }
    // 捕获指针：拖到窗口边缘甚至窗外也继续收 move/up，松手不会「丢事件」卡在拖动态
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* 指针已失效，忽略：没有捕获时拖到窗外会提前结束，不影响点击 */
    }
  }

  const onWidgetPointerMove = (e: React.PointerEvent<HTMLElement>): void => {
    // 已在拖动：只更新坐标并排队一次 rAF 重绘（同帧多次 move 合并成一次）
    const d = gridDrag.current
    if (d) {
      d.lastX = e.clientX
      d.lastY = e.clientY
      if (d.raf) return
      d.raf = requestAnimationFrame(() => {
        const cur = gridDrag.current
        if (!cur) return
        cur.raf = 0
        // 落点用快照矩形算；拖出网格外保持上一个落点（不要一离开就整片弹回去）
        const s = slotAt(cur, cur.lastX, cur.lastY)
        if (s !== null) cur.slot = s
        paintGridDrag(cur)
        scheduleAutoScroll(cur)
      })
      return
    }
    // 还没起拖：移动超过阈值就正式开始拖
    const p = gridPress.current
    if (!p || p.id !== e.pointerId) return
    if (Math.abs(e.clientX - p.x) <= GRID_DRAG_SLOP && Math.abs(e.clientY - p.y) <= GRID_DRAG_SLOP) return
    // 起拖了就不再是「长按」：清掉计时器，免得拖到一半突然进编辑态
    clearGridHold()
    const cards = gridRef.current?.querySelectorAll<HTMLElement>('.widget[data-page]')
    if (!cards || cards.length === 0) return
    const list = Array.from(cards)
    const pages = list.map((c) => Number(c.dataset.page))
    // 一次性读布局（起拖这一刻），之后全程不再读，避免每帧强制重排
    const rects = list.map((c) => {
      const r = c.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    })
    const offsets = list.map((c) => ({ x: c.offsetLeft, y: c.offsetTop }))
    const fromSlot = pages.indexOf(p.page)
    const body = gridBodyRef.current
    const session: GridDragSession = {
      page: p.page,
      fromSlot: fromSlot >= 0 ? fromSlot : 0,
      cards: list,
      pages,
      rects,
      offsets,
      originX: p.x,
      originY: p.y,
      lastX: e.clientX,
      lastY: e.clientY,
      slot: fromSlot >= 0 ? fromSlot : 0,
      raf: 0,
      // 有中/大卡时不能用「transform 让位」预览，降级为跟手 + 落点高亮
      mixed: pages.some((pid) => sizeOfPage(widgetSizes, pid) !== 'sm'),
      body,
      scrollTop0: body?.scrollTop ?? 0,
      maxScroll0: body ? Math.max(0, body.scrollHeight - body.clientHeight) : 0,
      autoRaf: 0,
      bodyRect: body
        ? (() => {
            const r = body.getBoundingClientRect()
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
          })()
        : null
    }
    gridDrag.current = session
    gridDragging.current = true
    gridPress.current = null
    clearCollapseTimer()
    // 只有这一次 setState：给网格挂上让位过渡类
    setDragPage(session.page)
    paintGridDrag(session)
    scheduleAutoScroll(session)
  }

  const onWidgetPointerUp = (e: React.PointerEvent<HTMLElement>): void => {
    const d = gridDrag.current
    clearGridHold()
    gridPress.current = null
    gridDragging.current = false
    if (!d) return
    // 松手瞬间的光标位置比最后一次 move 更准（快速甩动可能一帧都没派发 move）
    d.lastX = e.clientX
    d.lastY = e.clientY
    const s = slotAt(d, e.clientX, e.clientY)
    const slot = s !== null ? s : d.slot
    const from = d.page
    const sameSlot = slot === d.fromSlot
    endGridDrag()
    // 拖到岛外松手也不收起（SPEC-island-stay-expanded）：展开态只由失焦与 Esc 收起。
    // 拖动结束后浏览器仍会派发一次 click：吞掉它，否则会打开组件页。
    // （endGridDrag 里已经设过一次，这里不用重复——它同一个事件循环内仍然有效。）
    if (sameSlot) return
    reorderWidgets(from, slot)
  }

  /**
   * 把 from 放到第 slot 个格子上，其余卡顺移（SPEC-widget-drag）。
   *
   * 语义是「拖到第几格就放第几格」——比设置窗口那套「上半插前 / 下半插后」更适合网格：
   * 两列布局里一张卡有上下左右四个邻位，按左右半边判前后会跟直觉打架。
   * 这里直接以落点格号为最终下标，用户看到哪张卡占哪格，松手就是那个结果。
   */
  const reorderWidgets = (from: number, slot: number): void => {
    const pages = pagesCustom.pages
    const next = gridPreviewOrder(pages, from, slot)
    if (next.every((p, idx) => p === pages[idx])) return
    const value = { ...pagesCustom, pages: next }
    pagesCustomDirty.current = true
    setPagesCustom(value)
    // 与设置窗口同一条链路：写主进程，广播回来两边一起刷新
    window.island.prefsSet({ pagesCustom: value }).catch(() => {
      /* 写失败下次还是旧顺序，不打扰用户 */
    })
  }

  // 缩放动画（iOS 打开 App 的手感）：从起点矩形放大到目标容器的矩形。
  // 只在「点组件进去 / 点返回出来」时跑；窗口尺寸仍走原有的 setExpandedSize 链路。
  const lastViewRef = useRef<'grid' | number>('grid')
  useLayoutEffect(() => {
    if (lastViewRef.current === view) return
    lastViewRef.current = view
    const from = zoomFromRef.current
    zoomFromRef.current = null
    // 只有「从展开了歌词面板的宽页返回网格」才改等比缩放；其它路径保持原手感
    const fromLyric = zoomFromLyricRef.current
    zoomFromLyricRef.current = false
    if (!from || !expandedRef.current) return
    const el = view === 'grid' ? gridRef.current : pageFadeRef.current
    if (!el) return
    const to = el.getBoundingClientRect()
    if (to.width <= 0 || to.height <= 0) return
    // .app 上 zoom: 0.75：getBoundingClientRect 返回缩放后的屏幕坐标，
    // 而 transform 写在元素自己的布局坐标系里，位移要除回 zoom；scale 是无单位比例，直接用宽度比。
    const z = 0.75
    const dx = (from.left - to.left) / z
    const dy = (from.top - to.top) / z
    const sx = from.width / to.width
    const sy = from.height / to.height
    if (fromLyric) {
      /**
       * 歌词页（402×269）与网格（约 255×272）宽度差一倍：内容层再怎么缩放都会和
       * 岛背景的尺寸跳变打架。这里让**岛本身**从歌词页尺寸收窄到网格尺寸（220ms，
       * 窗口先撑到并集、结束后才缩），网格内容只做淡入，不再叠缩放。
       */
      const start = morphStartRef.current
      morphStartRef.current = null
      // 320ms：用户反馈 220ms 的收窄「基本没有什么动画」。除了拉长，还给网格一点
      // 匀称的缩放进场（0.95→1，不变形；网格比岛窄，放大前也不会被岛裁），
      // 让「内容」也动起来，而不只是外壳在收。
      // 起手透明度不能太低（旧版 0.25）：歌词一帧内消失后，岛会先空一下再淡入，
      // 看起来反而像闪了一下。0.45 起手，内容一直在，主要是尺寸在收。
      morphIslandSize(start, 320)
      const anim = el.animate(
        [
          { transform: 'scale(0.95)', opacity: 0.45 },
          { transform: 'none', opacity: 1 }
        ],
        { duration: 320, easing: 'cubic-bezier(0.45, 0, 0.55, 1)' }
      )
      return () => anim.cancel()
    }
    const anim = el.animate(
      [
        {
          transformOrigin: '0 0',
          transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
          opacity: 0.35
        },
        { transformOrigin: '0 0', transform: 'none', opacity: 1 }
      ],
      { duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    )
    return () => anim.cancel()
  }, [view, morphIslandSize])

  // 通知铃铛被点击 → 展开岛并直接落在通知页（page 2）。
  // 用户 2026-11-10 要求：点铃铛不必先展开到第一页再自己翻两下。
  // 与菜单「页面管理…」（见上方 useEffect）同一套路：先同步主进程窗口尺寸，再切页；
  // 已经在通知页时不再重放淡入动画（重放 = 页面重挂 = 用户看到的频闪）。
  const openNotifyPage = useCallback(() => {
    clearCollapseTimer()
    // 收起态点铃铛：这次渲染同时要播展开动画，不能关过渡（beginNavSnap 自己会判断）
    beginNavSnap()
    if (!expandedRef.current) {
      window.island.setExpanded(true)
      expandedRef.current = true
      setExpanded(true)
    }
    if (page !== 2) {
      primeWindowSize(2)
      setPage(2)
      setPageAnim((n) => n + 1)
    }
    // 铃铛是直达通知页的入口：不管刚才在网格还是别的页，都直接进通知页
    setView(2)
  }, [beginNavSnap, clearCollapseTimer, page, primeWindowSize])

  // 组件快捷键 → 展开并直达目标页（SPEC-page-shortcuts），与铃铛直达通知页同一套路。
  // 已在目标页时不重放切页动画，只让下面的聚焦 effect 把光标送回输入框（随手记）。
  const openComponentPage = useCallback(
    (target: number) => {
      clearCollapseTimer()
      beginNavSnap()
      if (!expandedRef.current) {
        window.island.setExpanded(true)
        expandedRef.current = true
        setExpanded(true)
      }
      if (page !== target) {
        primeWindowSize(target)
        setPage(target)
        setPageAnim((n) => n + 1)
      }
      setView(target)
    },
    [beginNavSnap, clearCollapseTimer, page, primeWindowSize]
  )

  useEffect(() => {
    if (openPageTick === 0 || openPageTick === lastOpenPageTick.current) return
    lastOpenPageTick.current = openPageTick
    const target = openPageTarget.current
    if (target === null) return
    // 页面管理里关掉的组件：主进程本不该注册它的快捷键，这里再兜一层，
    // 避免按到「看不到的页面」把岛弄成空面板。
    if (!enabledPages.includes(target)) return
    quickFocusPending.current = target === 5 // 随手记才有输入框要聚焦
    openComponentPage(target)
  }, [openPageTick, openComponentPage, enabledPages])

  // 切页渲染完成后再聚焦：输入框/编辑框都是 textarea，直接 focus 即可让原生光标接管。
  // 编辑页开着时优先聚焦编辑框，不打断已有草稿；否则聚焦底部输入框，光标放末尾。
  useEffect(() => {
    if (!quickFocusPending.current) return
    if (!expandedRef.current || view !== 5) return
    quickFocusPending.current = false
    const id = window.requestAnimationFrame(() => {
      const el =
        document.querySelector<HTMLTextAreaElement>('.note-editor-input') ??
        document.querySelector<HTMLTextAreaElement>('.note-input')
      if (!el) return
      el.focus()
      const end = el.value.length
      el.setSelectionRange(end, end)
    })
    return () => window.cancelAnimationFrame(id)
  }, [openPageTick, view])

  const onDragOverRoot = (e: React.DragEvent): void => {
    e.preventDefault()
    // 悬停期间不断续命，防止拖着拖着岛收走
    if (collapseTimer.current !== null) {
      window.clearTimeout(collapseTimer.current)
      window.island.logDiag('collapse suppressed by drag-over')
      collapseTimer.current = null
    }
  }

  // 整个岛都是投放区：文件可以落在面板任意位置
  const onDropRoot = (e: React.DragEvent): void => {
    e.preventDefault()
    // 正在拖置物架自己的条目：落在空白处不当作「新文件拖入」（虽然 shelfAdd 会去重，
    // 但会误触发高兴动画，且语义上这不是一次新投放）
    if (shelfDraggingRef.current) return
    if (!e.dataTransfer.files.length) return
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.island.filePath(f))
      .filter((p): p is string => !!p)
    if (paths.length === 0) return
    // 落在哪个页都算加进置物架（岛只有一个存放区），主进程回传后广播刷新
    void window.island.shelfAdd(paths).then((list) => {
      window.island.emitShelfAdded(list)
    })
  }

  /**
   * 单个状态组件（美化-03）：收起态胶囊与展开态头部共用这一份实现，避免两处 JSX 漂移。
   * 返回 null = 现在不该显示：未勾选（pagesCustom.collapsed[k] === false）或没有数据
   * （读不到电量 / 没有网络 / 今天没有未完成 / 没有未读通知），沿用收起态既有语义。
   * 只有 'pet' 会返回岛仔本体，且由调用方决定放在哪一层——展开态必须放在信息行外层，不能进 .head-info。
   */
  const renderStatusItem = (k: CollapsedKey): React.JSX.Element | null => {
    if (!pagesCustom.collapsed[k]) return null
    // 桌宠出门了（SPEC-deskpet-out / SPEC-deskpet-walk）：window 与 free 模式下
    // 岛里都不画它，否则会同时出现两只。只影响渲染，不动 pagesCustom.collapsed.pet
    // 的开关状态——切回 island 后用户原来「岛仔显不显示」的选择原样生效。
    if (k === 'pet' && (petMode === 'window' || petMode === 'free')) return null
    switch (k) {
      case 'battery': {
        // 电量环（美化-01 起在默认顺序第一位）；读不到电量不渲染。
        // 电量态轮次（2026-11-09）：充电态优先——charging 时弧变绿，
        // 低电量红（含数字）只在「没充电且 ≤20%」出现，两者占时以充电为准。
        // 小闪电按用户 2026-11-09 要求移除，充电只靠绿色弧表达。
        const low = battery !== null && !charging && battery <= 20
        return battery !== null ? (
          <span
            key="battery"
            className={`head-battery-ring ${low ? 'low' : ''} ${charging ? 'charging' : ''}`}
            role="img"
            aria-label={charging ? `充电中 · 电量 ${battery}%` : low ? `电量偏低 · ${battery}%` : `电量 ${battery}%`}
            title={charging ? `充电中 · 电量 ${battery}%` : low ? `电量偏低 · ${battery}%` : `电量 ${battery}%`}
          >
            <svg viewBox="0 0 36 36" aria-hidden="true">
              {/* 底环 + 进度环：stroke-dasharray 按 battery% 画弧（r=15.5 周长≈97.4） */}
              <circle className="ring-bg" cx="18" cy="18" r="15.5" />
              <circle
                className="ring-fg"
                cx="18"
                cy="18"
                r="15.5"
                strokeDasharray={`${(battery / 100) * 97.4} 97.4`}
                transform="rotate(-90 18 18)"
              />
            </svg>
            <span className="ring-num">{battery}</span>
          </span>
        ) : null
      }
      case 'pet':
        return <Pet key="pet" skin={petSkin} mood={mood} size="tiny" />
      case 'clock':
        return (
          <span key="clock" className="collapsed-clock">
            {formatClock(now, clockFormat)}
          </span>
        )
      case 'net': {
        // 网络（US-005 / 2026-11-19 用户参考图）：有网显示 Wi-Fi 弧线 / 网线；
        // 没网（Wi-Fi 断开，或连上但上不了网）显示系统风格的「地球 + 斜杠」。
        // wifi=null 只代表状态读取失败，保持不渲染，避免把读失败误报成断网。
        if (wifi === null) return null
        const netOk = wifi.connected && wifi.online
        const kindName = wifi.kind === 'ethernet' ? '网线' : 'Wi-Fi'
        const title = netOk
          ? `${kindName}：${wifi.name ?? ''}（网络正常）`
          : wifi.connected
            ? `${kindName}：${wifi.name ?? ''}（连上了但上不了网）`
            : '网络未连接（没有可用的 Wi-Fi 或网线）'
        const aria = netOk
          ? `${kindName}已连接，网络正常`
          : wifi.connected
            ? `${kindName}已连接但没有网络`
            : '网络未连接'
        return (
          <span
            key="net"
            className={`collapsed-wifi ${netOk ? '' : 'offline'}`}
            title={title}
            role="img"
            aria-label={aria}
          >
            {netOk ? wifi.kind === 'ethernet' ? <IcoEthernet /> : <IcoWifi /> : <IcoNoNet />}
          </span>
        )
      }
      case 'todo':
        // 待办剩余：只在真有未完成的事时出现，全部做完就收起不再催。
        // US-033 起统计口径是「待办 + 今天的日程」，所以文案用「件没做完」
        return todoStats.total - todoStats.done > 0 ? (
          <span
            key="todo"
            className="collapsed-todo"
            title={`今天还有 ${todoStats.total - todoStats.done} 件没做完（共 ${todoStats.total} 件）`}
            role="img"
            aria-label={`今天还有 ${todoStats.total - todoStats.done} 件没做完`}
          >
            <b className="collapsed-todo-num">{todoStats.total - todoStats.done}</b>
          </span>
        ) : null
      case 'bell':
        // 通知铃铛（美化-01）：有未读时白铃铛 + 右上红点；无未读不渲染。
        // 2026-11-10 起可点：点它 = 展开岛并直接跳到通知页（用户要求，不必再自己翻页）。
        // 必须 stopPropagation——岛根节点 onClick 在收起态是 toggle()，冒泡上去会刚展开又被收起。
        return notifyUnread > 0 ? (
          <span
            key="bell"
            className="collapsed-bell"
            title={`${notifyUnread} 条未读通知，点击查看`}
            role="button"
            tabIndex={0}
            aria-label={`${notifyUnread} 条未读通知，点击查看`}
            onClick={(e) => {
              e.stopPropagation()
              openNotifyPage()
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                e.stopPropagation()
                openNotifyPage()
              }
            }}
          >
            <IcoBellSolid />
            <i className="bell-badge" aria-hidden="true" />
          </span>
        ) : null
      default:
        return null
    }
  }

  // 形态对不上的旧图不显示：收起态那条窄图铺到展开态上，会把整块玻璃染成它那一行的颜色
  // （2026-11-29 用户截图「下面明明是黑的、岛还是蓝的」）。等新形态的第一拍到了再挂回来。
  const shownBackdrop = backdrop && backdrop.open === expanded ? backdrop.url : null

  return (
    <div className="app">
      <div
        className={`island ${expanded ? 'expanded' : 'collapsed'} ${
          expanded ? (view === 'grid' ? 'view-grid' : `page-${view}`) : ''
        } ${!expanded && lyricMode ? 'lyric-mode' : ''} ${!expanded && lyricSnap ? 'lyric-snap' : ''} ${
          navSnap ? 'nav-snap' : ''
        } ${
          entrance ? `island-anim-${entrance}` : ''
        } ${entrance === 'open' ? 'island-entrance' : ''} ${canvasReady || shownBackdrop ? 'has-backdrop' : ''}`}
        // 亮背景加深系数（2026-11-25）：只有暗色玻璃主题用到，其它主题的 CSS 不引用这个变量
        style={{ '--island-lit': String(backdropLit) } as React.CSSProperties}
        ref={islandRef}
        onMouseEnter={onEnter}
        // US-041 摸边唤回后的「移开回隐」：避让临时现身期间鼠标离开岛窗口 → 上报主进程。
        // React DOM 事件没有原生 mouseleave 的 relatedTarget 语义（crossing 出窗口时
        // relatedTarget=null），这里合并原 onLeave 与 edgeLeave 上报。
        onMouseLeave={(e) => {
          onLeave()
          if (e.nativeEvent.relatedTarget === null && !expandedRef.current) {
            window.island.edgeLeave()
          }
        }}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeaveRoot}
        onDragOver={onDragOverRoot}
        onDrop={(e) => {
          onDropRoot(e)
          onDragLeaveRoot()
          if (!shelfDraggingRef.current && e.dataTransfer.files.length) pulseHappy()
        }}
        onClick={() => {
          // 展开态点面板空白处（非控件）回到第一页而非直接收起？——收起语义保留：点空白收起
          if (!expanded) toggle()
        }}
        // 岛内右键 → 弹应用菜单（US-034）。窗口无边框、任务栏无图标，
        // 右键是用户最容易想到的「怎么关掉这个东西」，菜单里给一条真正的退出。
        // 这里必须拦住浏览器默认右键菜单，否则弹的是 Chromium 的「后退/刷新」那种。
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          // 菜单打开期间不许自动收起（SPEC-app-menu-collapse）：置标记并清掉可能已排队的收起
          appMenuOpenRef.current = true
          clearCollapseTimer()
          window.island.showAppMenu()
        }}
        role="button"
        tabIndex={0}
        aria-label={expanded ? `${PAGE_META[page]?.label ?? '页面'}面板` : '灵动岛，回车展开'}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            toggle()
          }
        }}
      >
        {/* 真透视底图（SPEC-island-themes 第二轮）：截图 + 同款 veil，底图 z-index:-2、veil z-index:-1，
            压在岛体背景之上、内容之下（见 styles.css 的 .island-backdrop 段）。
            没有底图时这两层不存在，岛体自己就是静态的 veil。 */}
        {/* 持续流画布常驻挂载（SPEC-backdrop-live-stream）：mono 和首帧未到时只是隐藏。
            保留最后一帧，切主题/从 mono 回玻璃时不会先退回静态兜底。
            流不可用时才退回快照背景图（!canvasReady && shownBackdrop）；兜底 div 也放在 veil 之前。 */}
        <canvas
          ref={liveCanvasRef}
          className="island-backdrop"
          aria-hidden="true"
          style={{ visibility: canvasReady && islandTheme !== 'mono' ? 'visible' : 'hidden' }}
        />
        {islandTheme !== 'mono' && !canvasReady && shownBackdrop && (
          <div
            className="island-backdrop"
            style={{ backgroundImage: `url(${shownBackdrop})` }}
            aria-hidden="true"
          />
        )}
        {islandTheme !== 'mono' && (canvasReady || shownBackdrop) && (
          <div className="island-veil" aria-hidden="true" />
        )}
        {expanded ? (
          <>
          {view === 'grid' ? (
            /* 组件首页（SPEC-island-widget-grid）：iOS 主屏式组件网格。
               五张卡等大（2026-11-27 SPEC-widget-drag：音乐不再是横跨两列的宽卡，
               否则拖到中间会挤出一个空洞）；按「页面管理」的显隐与顺序排列。
               点任一组件 → 记下它的矩形，交给 view 变化后的 layout effect 做放大动画。
               按住拖动即可换位（见上面的 onWidgetPointer*）。 */
            <div className="widget-grid" ref={gridRef}>
              <div className="wg-head">
                <span className="wg-brand">灵动岛</span>
                {/* 不改放日期：右侧状态区里的时钟可能已经是「日期+时间」档，再放一遍就重复了 */}
                <span className="wg-spacer" />
                {gridEdit ? (
                  <button
                    type="button"
                    className="wg-done"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      exitGridEdit()
                    }}
                  >
                    完成
                  </button>
                ) : (
                  <span className="head-info wg-status">
                    {/* 网格头部只留「系统状态」四项：电量/时钟/网络/铃铛。
                        网格头部不放岛仔；待办剩余数字也不放——下面的待办组件卡已经有完成度，
                        再放一个就是重复（2026-11-24 用户截图反馈）。 */}
                    {pagesCustom.order
                      .filter((k) => k !== 'pet' && k !== 'todo')
                      .map((k) => renderStatusItem(k))}
                  </span>
                )}
              </div>
              <div
                ref={gridBodyRef}
                className={`wg-body${dragPage !== null ? ' wg-reflow' : ''}${gridEdit ? ' wg-edit' : ''}`}
              >
                {enabledPages.map((i) => {
                  const pct = i === 0 && todoStats.total > 0 ? todoStats.done / todoStats.total : 0
                  const meta =
                    i === 0
                      ? todoStats.total > 0
                        ? `${todoStats.done}/${todoStats.total} 已完成`
                        : '今天还没安排'
                      : i === 1
                        ? '文件收纳'
                        : i === 2
                          ? notifyUnread > 0
                            ? `${notifyUnread} 条未读`
                            : '没有新消息'
                          : i === 3
                            ? '今天与以后'
                            : i === 4
                              ? '播放控制'
                              : '记下想法'
                  // 「透明玻璃」主题的说明行：数字已经单独放在右上，这里只留单位/范围，避免重复
                  const sub =
                    i === 0 ? '已完成' : i === 1 ? '文件收纳' : i === 2 ? '条未读' : i === 3 ? '今天与以后' : i === 4 ? '播放控制' : '灵感'
                  // 尺寸（SPEC-widget-sizes）：只有待办本轮开放中/大；其余五卡恒为小卡。
                  const size = sizeOfPage(widgetSizes, i)
                  const wide = i === 0 && size !== 'sm'
                  const nextTodo = gridBoardItems.find((it) => !it.done)
                  // 拖动中的 transform 与 .wg-dragging 类都由 paintGridDrag 直接写 DOM，
                  // 这里不读 dragPage —— 否则每帧都要重渲染整棵 App 树（见拖动那段的注释）。
                  // 卡片用 div + role=button：大卡里要嵌真正的 <button>（任务勾选框），
                  // <button> 不能嵌套 <button>。
                  return (
                    <div
                      key={i}
                      role="button"
                      tabIndex={0}
                      className={`widget${size === 'md' ? ' size-md' : size === 'lg' ? ' size-lg' : ''}`}
                      data-page={i}
                      aria-label={gridEdit ? `${PAGE_META[i].label}组件` : `打开${PAGE_META[i].label}`}
                      // 拖动（SPEC-widget-drag）。draggable=false 挡住浏览器自带的
                      // 「拖拽图片/文字」原生行为，否则按住卡里的 <img>/文字会先触发它。
                      draggable={false}
                      onPointerDown={onWidgetPointerDown(i)}
                      onPointerMove={onWidgetPointerMove}
                      onPointerUp={onWidgetPointerUp}
                      onPointerCancel={() => endGridDrag()}
                      onClick={(e) => {
                        e.stopPropagation()
                        // 刚拖完 / 刚长按进编辑态的那次 click 不算点击：否则会顺带打开组件页。
                        // 吞掉后立刻把标记和定时器都清掉，别让窗口内的后续点击也被误吞。
                        if (gridSwallowClick.current) {
                          gridSwallowClick.current = false
                          if (gridSwallowTimer.current !== null) {
                            window.clearTimeout(gridSwallowTimer.current)
                            gridSwallowTimer.current = null
                          }
                          return
                        }
                        // 编辑态点卡片 = 调整（本轮只有待办有尺寸菜单），不打开页面
                        if (gridEdit) {
                          if (i === 0) setSizeMenuPage(0)
                          return
                        }
                        openPageFromGrid(i, e.currentTarget)
                      }}
                      onKeyDown={(e) => {
                        // 卡片是 div 模拟按钮：Enter / 空格等价点击；大卡里的任务勾选框除外
                        if (e.key !== 'Enter' && e.key !== ' ') return
                        if ((e.target as HTMLElement).closest('.wg-task')) return
                        e.preventDefault()
                        e.currentTarget.click()
                      }}
                    >
                      {/* 3D 贴纸：只在「透明玻璃」主题下显示，另外三套 display:none（见 styles.css） */}
                      <img className="widget-sticker" src={WIDGET_STICKERS[i]} alt="" aria-hidden="true" />
                      {wide ? (
                        <>
                          <div className="wg-todo-head">
                            <span className="widget-icon blue">{PAGE_META[0].icon()}</span>
                            <span className="widget-label">待办</span>
                            <span className="wg-todo-count">
                              {todoStats.total > 0 ? `${todoStats.done}/${todoStats.total}` : '今天还没安排'}
                            </span>
                            {todoStats.total > 0 && (
                              <svg className="wg-todo-ring" viewBox="0 0 36 36" aria-hidden="true">
                                <circle className="widget-ring-bg" cx="18" cy="18" r="15.5" />
                                <circle
                                  className="widget-ring-fg"
                                  cx="18"
                                  cy="18"
                                  r="15.5"
                                  strokeDasharray={`${pct * 97.4} 97.4`}
                                  transform="rotate(-90 18 18)"
                                />
                              </svg>
                            )}
                          </div>
                          {size === 'lg' ? (
                            <div className="wg-todo-list">
                              {gridBoardItems.slice(0, 5).map((item) => (
                                <button
                                  key={item.key}
                                  type="button"
                                  className={`wg-task${item.done ? ' done' : ''}`}
                                  // 勾选不该触发卡片拖动/长按；点勾选框也不打开待办页
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    item.toggle()
                                  }}
                                >
                                  <span className="wg-check" aria-hidden="true" />
                                  <span className="wg-task-text">{item.text}</span>
                                </button>
                              ))}
                              {gridBoardItems.length === 0 && <span className="wg-task-empty">今天没有待办</span>}
                            </div>
                          ) : (
                            <div className="wg-todo-next">
                              {nextTodo ? `下一件：${nextTodo.text}` : '今天都完成了'}
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          <span className={`widget-icon ${i === 0 ? 'blue' : i === 1 ? 'amber' : i === 2 ? 'red' : i === 3 ? 'green' : 'violet'}`}>
                            {PAGE_META[i].icon()}
                          </span>
                          {/* 右上大数字：同样只在「透明玻璃」下显示；没有数的卡不渲染，避免出现空位 */}
                          {i === 0 && todoStats.total > 0 && (
                            <span className="widget-num">
                              {todoStats.done}
                              <i>/{todoStats.total}</i>
                            </span>
                          )}
                          {i === 1 && shelfCount > 0 && <span className="widget-num">{shelfCount}</span>}
                          {i === 2 && notifyUnread > 0 && <span className="widget-num">{notifyUnread}</span>}
                          {i === 3 && scheduleCount > 0 && <span className="widget-num">{scheduleCount}</span>}
                          {i === 5 && noteCount > 0 && <span className="widget-num">{noteCount}</span>}
                          <span className="widget-label">{PAGE_META[i].label}</span>
                          <span className="widget-meta">{meta}</span>
                          <span className="widget-sub">{sub}</span>
                          {i === 0 && todoStats.total > 0 && (
                            /* 待办卡右下角的小进度环：与头部 n/m 同一份统计，只是换成图形 */
                            <svg className="widget-ring" viewBox="0 0 36 36" aria-hidden="true">
                              <circle className="widget-ring-bg" cx="18" cy="18" r="15.5" />
                              <circle
                                className="widget-ring-fg"
                                cx="18"
                                cy="18"
                                r="15.5"
                                strokeDasharray={`${pct * 97.4} 97.4`}
                                transform="rotate(-90 18 18)"
                              />
                            </svg>
                          )}
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
              {gridEdit && sizeMenuPage === 0 && (
                <div
                  className="wg-size-pop"
                  role="dialog"
                  aria-label="待办组件大小"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <span className="wg-size-title">待办 · 组件大小</span>
                  {(
                    [
                      ['sm', '小', '1 × 1'],
                      ['md', '中', '2 × 1'],
                      ['lg', '大', '2 × 2']
                    ] as const
                  ).map(([s, label, dim]) => {
                    const on = sizeOfPage(widgetSizes, 0) === s
                    return (
                      <button
                        key={s}
                        type="button"
                        className={`wg-size-opt${on ? ' on' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          applyWidgetSize(0, s)
                        }}
                      >
                        <span className={`wg-size-sig ${s}`} aria-hidden="true" />
                        <span className="wg-size-name">{label}</span>
                        <span className="wg-size-dim">{dim}</span>
                        {on && (
                          <span className="wg-size-check" aria-hidden="true">
                            ✓
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
          <>
            <div className="panel-head">
              {/* 第一行：页面身份（徽章 + 标题）+ 岛仔 + 右侧完成度。
                  2026-11-18（SPEC-expanded-head-two-rows）：状态区原来和标题挤在同一行，
                  dateWeek 档时钟被 50% 宽的绝对居中盒压成三行并压住标题；改成上下两行后
                  状态行独占整宽居中，标题再长也不会和它抢横向空间。 */}
              <div className="head-top">
                {/* 返回组件首页（SPEC-island-widget-grid）：从网格点进来的页面左侧多一个返回键。
                    翻页器仍保留，所以这里只负责回网格，不做上一页。 */}
                <button
                  type="button"
                  className="panel-back"
                  title="返回组件首页"
                  aria-label="返回组件首页"
                  onClick={(e) => {
                    e.stopPropagation()
                    backToGrid()
                  }}
                >
                  ‹
                </button>
                <span className="panel-badge">
                  <span className="panel-badge-icon">{PAGE_META[page].icon()}</span>
                </span>
                <span className="panel-title">{PAGE_META[page].label}</span>
                {pagesCustom.collapsed.pet && <span className="head-pet">{renderStatusItem('pet')}</span>}
                <span className="panel-head-spacer" />
                {/* 音源胶囊只在音乐页出现（SPEC-music-source-picker A 方案） */}
                {page === 4 && <MusicSourceChip />}
                {/* 完成度：美化-04 起左边加一个小圆环（Apple Watch 同心环的单环版），
                    右边仍是纯数字「n/m」。数字节点的类名与文本格式保持原样不动——
                    e2e-todo-today / e2e-collapsed-todo 都对 `.todo-stat .todo-count` 的文本做精确比对。 */}
                {page === 0 && (
                  <span className="todo-stat">
                    <svg className="todo-ring" viewBox="0 0 24 24" aria-hidden="true">
                      <circle className="todo-ring-bg" cx="12" cy="12" r="9" />
                      <circle
                        className={`todo-ring-fg ${todoStats.total > 0 && todoStats.done >= todoStats.total ? 'full' : ''}`}
                        cx="12"
                        cy="12"
                        r="9"
                        strokeDasharray={RING_CIRC}
                        strokeDashoffset={RING_CIRC * (1 - (todoStats.total > 0 ? todoStats.done / todoStats.total : 0))}
                      />
                    </svg>
                    <b className="todo-count">
                      {todoStats.done}/{todoStats.total}
                    </b>
                  </span>
                )}
              </div>
              {/* 第二行：顶部常驻信息（对照参考工具：展开后收起态的信息 UI 不消失）。
                  美化-03：与收起态共用同一套 pagesCustom（显隐 + 顺序）——
                  岛仔不参与排序，放在第一行；其余组件按 order 在这一行居中。 */}
              <span className="head-status">
                <span className="head-info">
                  {pagesCustom.order.filter((k) => k !== 'pet').map((k) => renderStatusItem(k))}
                </span>
              </span>
            </div>
            <div className="panel-body">
              {/* 点面板主体不再整体收起：stopPropagation 由内部控件自理 */}
              {/* 置物架/通知页工具条（视图按钮、清空、已读）要贴岛右缘：
                  这两页内容宽度是自适应的，page-fade 不撑满时工具条只到内容右边界、按钮悬在中间。
                  加 wide 让该页整行占满（第 1/4 页内容本身接近满宽，保持原样不动） */}
              <div
                key={pageAnim}
                ref={pageFadeRef}
                onClick={(e) => e.stopPropagation()}
                className={`page-fade ${page === 1 || page === 2 ? 'wide' : ''} ${
                  page === 1 ? 'page-shelf' : page === 2 ? 'page-notify' : ''
                } ${pageReady ? 'page-ready' : ''}`}
              >
                {page === 0 ? (
                  <TodoPanel onDonePulse={onDonePulse} onStats={onTodoStats} refreshTick={dataTick} />
                ) : page === 1 ? (
                  <ShelfPanel
                    onDragStateChange={(d) => {
                      shelfDraggingRef.current = d
                    }}
                  />
                ) : page === 2 ? (
                  <NotifyPanel
                    onUnread={onNotifyUnread}
                    refreshTick={notifyRefreshTick}
                    onOpenUpdate={openUpdateSettings}
                  />
                ) : page === 3 ? (
                  <SchedulePanel refreshTick={dataTick} />
                ) : page === 4 ? (
                  <MusicPanel
                    onLyricOpenChange={onLyricOpenChange}
                    desktopLyricEnabled={desktopLyricEnabled}
                  />
                ) : (
                  <NotePanel onCount={setNoteCount} refreshTick={dataTick} />
                )}
              </div>
            </div>
          </>
          )}
          {/* 测试兼容钩子（SPEC-island-no-pager）：底部翻页器已从界面移除——网格是入口、
              返回键回网格。旧 e2e 仍有 20 多个脚本通过 `.dots .dot` 切页，这里保留一组
              display:none 的按钮，网格态和页面态都在 DOM 里（脚本常在展开后先数圆点），
              程序化点击照常触发 gotoPage；用户看不到、点不到。
              等脚本全部改成「返回网格 → 点组件」后，这块和 .dot 样式可一起删。 */}
          <div className="dots dots-compat" aria-hidden="true">
            {enabledPages.map((i) => (
              <button
                key={i}
                type="button"
                className={`dot ${i === page ? 'active' : ''}`}
                tabIndex={-1}
                aria-label={`跳到第 ${i + 1} 页：${PAGE_META[i].label}`}
                onClick={(e) => {
                  e.stopPropagation()
                  gotoPage(i)
                }}
              />
            ))}
          </div>
          </>
        ) : (
          <>
            {/* 收起态组件按「页面管理」（US-032 / 美化-02）的开关显隐、按 order 排列。
                order 恒含全部 6 项（normalizeOrder 会补齐），关掉的只是不渲染，位置信息保留。
                渲染实现抽到 renderStatusItem（美化-03），与展开态头部共用同一份。
                播放音乐时整条换成歌词条（SPEC-collapsed-lyric-bar），没歌词就原样显示这些组件。 */}
            <CollapsedStatusRow
              enabled={collapsedLyricEnabled}
              order={pagesCustom.order}
              renderItem={renderStatusItem}
              onLyricMode={onLyricMode}
              petEnabled={pagesCustom.collapsed.pet}
              petSkin={petSkin}
              petMode={petMode}
              mood={mood}
            />

          </>
        )}
      </div>
      {/* 新消息到岛横幅（US 通知图标故事）：显示在胶囊正下方，5 秒后收回。
          必须挂在 .app 层（island 的兄弟节点）而不是 island 内——island 有 overflow:hidden
          （圆角裁内容），横幅 top 超出胶囊下边界会被整个裁掉，屏幕上一个像素都不画
          （六轮排障最终根因：CDP 查得到 DOM 和 rect，但渲染被裁）。 */}
      {banner !== null && !expanded && (
        <div
          className={`collapsed-banner${banner.count > 1 ? ' banner-shake' : ''}`}
          key={banner.count} // 条数变化时重挂节点：重播入场动画+抖动
          role="button"
          tabIndex={0}
          title="点击打开来源应用"
          aria-label={`新消息：${banner.item.appLabel} ${banner.item.title}，共 ${banner.count} 条，点击打开`}
          onClick={openFromBanner}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') openFromBanner()
          }}
        >
          <span className="banner-count" aria-hidden="true">
            {banner.count > 99 ? '99+' : banner.count}
          </span>
          {banner.item.icon ? (
            <img className="banner-icon" src={iconUrl(banner.item.icon)} alt="" aria-hidden="true" />
          ) : (
            <span className="banner-icon banner-icon-fallback" aria-hidden="true">
              {banner.item.appLabel.slice(0, 1)}
            </span>
          )}
          <span className="banner-text">
            <span className="banner-app">{banner.item.appLabel}</span>
            <span className="banner-title">{banner.item.title}</span>
          </span>
        </div>
      )}
      {/* US-039 验证码横幅：与通知横幅共用横幅位（互斥渲染，通知优先级高——通知横幅在显示时本组件不渲染）。点击 = 复制验证码；Esc = 关闭 */}
      {codeBanner !== null && !expanded && banner === null && (
        <div
          className="collapsed-banner code-banner"
          key={codeBanner} // 码变化时重挂重播动画
          role="button"
          tabIndex={0}
          title={codeCopied ? '已复制到剪贴板' : '点击复制验证码'}
          aria-label={`验证码 ${codeBanner}，点击复制`}
          onClick={copyCodeBanner}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') copyCodeBanner()
            if (e.key === 'Escape') closeCodeBanner()
          }}
        >
          <span className="banner-code-badge" aria-hidden="true">验证码</span>
          <span className="banner-code-text">{codeBanner}</span>
          {codeCopied && <span className="banner-code-copied" aria-hidden="true">已复制</span>}
        </div>
      )}
      {/* 新版本横幅：优先级最低——通知/验证码横幅在显示时先不抢位 */}
      {updateBanner !== null && !expanded && banner === null && codeBanner === null && (
        <div
          className="collapsed-banner update-banner"
          key={updateBanner}
          role="button"
          tabIndex={0}
          title="点击打开设置查看更新"
          aria-label={`灵动岛 ${updateBanner} 可更新，点击打开设置`}
          onClick={openUpdateBanner}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') openUpdateBanner()
          }}
        >
          <span className="banner-update-badge" aria-hidden="true">更新</span>
          <span className="banner-text">
            <span className="banner-app">灵动岛 {updateBanner}</span>
            <span className="banner-title">可更新，点击查看</span>
          </span>
        </div>
      )}
    </div>
  )
}


