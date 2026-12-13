import { app, BrowserWindow, ipcMain, Notification } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  FocusDuration,
  FocusSession,
  FocusState,
  FocusWaterState,
  WaterInterval
} from '../shared/types'
import {
  DEFAULT_WATER_INTERVAL,
  FOCUS_DURATIONS,
  WATER_INTERVALS
} from '../shared/types'

/**
 * 专注计时与喝水提醒（SPEC-focus-water，2026-12-13）。
 *
 * 形态由用户选定：入口与状态只放「设置页 + 托盘」。
 * - 专注：25/45/60 分钟，可暂停 / 继续 / 放弃；结束弹系统通知；
 *   会话落盘，重启后接着按 endsAt 走，过期的静默清掉。
 * - 喝水：默认关闭；开启后按间隔在 08:00–22:00 提醒，记录当天杯数。
 *
 * 时间戳口径：全部用本地时间的毫秒时间戳；`day` 是本地日期 'YYYY-MM-DD'，
 * 不能用 toISOString（那是 UTC，会差一天）。
 */

interface FocusFile {
  session: FocusSession | null
  water: FocusWaterState
}

let session: FocusSession | null = null
let water: FocusWaterState = defaultWater()
let timer: ReturnType<typeof setInterval> | null = null
/** 托盘刷新回调：由 index.ts 注入；只在「分钟数变化」或状态变化时调用，避免每秒重建菜单 */
let onTrayChange: (() => void) | null = null
/** 上一次通过托盘可见的剩余分钟，用来判断要不要刷新 */
let lastTrayMinute = -1
/** 上次广播给渲染层的秒数，避免同一秒重复发 */
let lastEmitedSecond = -1

function dayKey(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function defaultWater(): FocusWaterState {
  return {
    enabled: false,
    intervalMin: DEFAULT_WATER_INTERVAL,
    cups: 0,
    day: dayKey(),
    lastRemindedAt: null
  }
}

function filePath(): string {
  return join(app.getPath('userData'), 'focus.json')
}

function normalizeInterval(v: unknown): WaterInterval {
  return typeof v === 'number' && (WATER_INTERVALS as readonly number[]).includes(v)
    ? (v as WaterInterval)
    : DEFAULT_WATER_INTERVAL
}

function normalizeDuration(v: unknown): FocusDuration | null {
  return typeof v === 'number' && (FOCUS_DURATIONS as readonly number[]).includes(v)
    ? (v as FocusDuration)
    : null
}

function normalizeWater(raw: unknown): FocusWaterState {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const today = dayKey()
  const cups = typeof src.cups === 'number' && Number.isFinite(src.cups)
    ? Math.min(99, Math.max(0, Math.floor(src.cups)))
    : 0
  const sameDay = src.day === today
  return {
    enabled: src.enabled === true,
    intervalMin: normalizeInterval(src.intervalMin),
    cups: sameDay ? cups : 0,
    day: today,
    lastRemindedAt:
      sameDay && typeof src.lastRemindedAt === 'number' && Number.isFinite(src.lastRemindedAt)
        ? src.lastRemindedAt
        : null
  }
}

function normalizeSession(raw: unknown): FocusSession | null {
  if (!raw || typeof raw !== 'object') return null
  const src = raw as Record<string, unknown>
  const durationMin = normalizeDuration(src.durationMin)
  if (durationMin === null) return null
  const startedAt = typeof src.startedAt === 'number' ? src.startedAt : Date.now()
  const endsAt = typeof src.endsAt === 'number' && Number.isFinite(src.endsAt) ? src.endsAt : null
  const remainingMs =
    typeof src.remainingMs === 'number' && Number.isFinite(src.remainingMs) && src.remainingMs > 0
      ? src.remainingMs
      : null
  // 运行中必须只有 endsAt，暂停必须只有 remainingMs；两者都不合法就当没有会话
  if (endsAt !== null && remainingMs === null) {
    // 已经过期的会话静默清掉：重启时补弹一条旧通知只会打扰
    return endsAt <= Date.now() ? null : { durationMin, startedAt, endsAt, remainingMs: null }
  }
  if (remainingMs !== null && endsAt === null) {
    return { durationMin, startedAt, endsAt: null, remainingMs }
  }
  return null
}

function load(): void {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const raw = JSON.parse(readFileSync(filePath(), 'utf8')) as Partial<FocusFile>
    session = normalizeSession(raw.session)
    water = normalizeWater(raw.water)
    // 归一化会清掉过期会话、跨天杯数；立刻写回，文件里不再留着已被逻辑丢弃的旧状态
    save()
  } catch {
    session = null
    water = defaultWater()
  }
}

function save(): void {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const data: FocusFile = { session, water }
    writeFileSync(filePath(), JSON.stringify(data, null, 2), 'utf8')
  } catch {
    /* 写失败不影响当前会话，下次状态变化再试 */
  }
}

function remainingNow(): number {
  if (!session) return 0
  if (session.endsAt !== null) return Math.max(0, session.endsAt - Date.now())
  return Math.max(0, session.remainingMs ?? 0)
}

/** 供托盘与 IPC 读取的快照（剩余时间按当前时刻现算） */
export function getFocusState(): FocusState {
  return { session, remainingMs: remainingNow(), water: { ...water } }
}

/** 通知设置窗口与托盘状态；同一秒内重复调用会被合并 */
function emit(force = false): void {
  const second = Math.floor(Date.now() / 1000)
  if (!force && second === lastEmitedSecond) return
  lastEmitedSecond = second
  const state = getFocusState()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('focus:changed', state)
  }
  const minute = session ? Math.ceil(remainingNow() / 60_000) : -1
  // force=true（开始/暂停/继续/放弃/结束/喝水变化）必须无条件刷新：
  // 旧实现只比较分钟数，而无会话时 minute 恰好和初始值 -1 相同，于是放弃或自然结束后
  // 托盘一直停留在「专注中/已暂停」的旧快照上，喝水行也不会出现（独立验收发现）。
  // 运行中只在整分钟边界重建，不按秒刷新：托盘菜单是原生对象，打开期间替换它有
  // 生命周期风险；标签里的 mm:ss 最多落后一分钟，设置页里的倒计时是实时的。
  if (force || minute !== lastTrayMinute) {
    lastTrayMinute = minute
    onTrayChange?.()
  }
}

function notify(title: string, body: string): void {
  // e2e 专用：只验证状态与落盘，不弹真实通知（生产不设）
  if (process.env.ISLAND_NO_FOCUS_NOTIFY === '1') return
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show()
  } catch {
    /* 通知失败不影响计时 */
  }
}

/** 跨天：杯数与提醒计时归零（日期按本地时区） */
function ensureDay(): boolean {
  const today = dayKey()
  if (water.day === today) return false
  water.day = today
  water.cups = 0
  water.lastRemindedAt = null
  return true
}

function finishFocus(): void {
  if (!session) return
  const done = session.durationMin
  session = null
  lastTrayMinute = -1
  save()
  notify('专注结束', `你完成了 ${done} 分钟专注，休息一下。`)
  emit(true)
}

/**
 * 当前小时。e2e 用 `ISLAND_WATER_HOUR_OVERRIDE` 固定小时来覆盖 08:00–22:00 的两个分支
 * （测试不能改系统时间）；非法值回落系统时间。与 ISLAND_FOCUS_TICK_MS 同属测试钩子。
 */
function currentHour(): number {
  const raw = Number(process.env.ISLAND_WATER_HOUR_OVERRIDE)
  if (Number.isInteger(raw) && raw >= 0 && raw <= 23) return raw
  return new Date().getHours()
}

/** 喝水到点检查：只在 08:00–22:00 提醒，上次提醒/喝一杯之后重新计时 */
function checkWater(): void {
  if (!water.enabled) return
  const hour = currentHour()
  if (hour < 8 || hour >= 22) return
  if (water.lastRemindedAt === null) {
    // 刚打开开关：从此刻开始计时，避免一开就弹
    water.lastRemindedAt = Date.now()
    save()
    return
  }
  if (Date.now() - water.lastRemindedAt < water.intervalMin * 60_000) return
  water.lastRemindedAt = Date.now()
  save()
  notify('该喝水了', `距离上次喝水已经 ${water.intervalMin} 分钟，起来接杯水吧。`)
  emit(true)
}

function tick(): void {
  let changed = ensureDay()
  if (session && session.endsAt !== null) {
    if (session.endsAt <= Date.now()) {
      finishFocus()
      return
    }
    // 运行中每秒广播一次，设置页倒计时才能走秒
    emit()
  }
  if (changed) {
    save()
    emit(true)
  }
  checkWater()
}

/**
 * 开始一轮专注。设置页 IPC 与托盘菜单共用这一条路径：
 * 托盘点「开始专注 → 25 分钟」时不再绕回设置页，点完立刻有状态。
 */
export function startFocus(durationMin: FocusDuration): FocusState {
  const now = Date.now()
  session = {
    durationMin,
    startedAt: now,
    endsAt: now + durationMin * 60_000,
    remainingMs: null
  }
  lastTrayMinute = -1
  save()
  emit(true)
  return getFocusState()
}

export function pauseFocus(): FocusState {
  if (session && session.endsAt !== null) {
    const left = Math.max(0, session.endsAt - Date.now())
    if (left <= 0) {
      finishFocus()
    } else {
      session = { ...session, endsAt: null, remainingMs: left }
      lastTrayMinute = -1
      save()
      emit(true)
    }
  }
  return getFocusState()
}

export function resumeFocus(): FocusState {
  if (session && session.endsAt === null && session.remainingMs !== null) {
    session = {
      ...session,
      endsAt: Date.now() + Math.max(1000, session.remainingMs),
      remainingMs: null
    }
    lastTrayMinute = -1
    save()
    emit(true)
  }
  return getFocusState()
}

export function cancelFocus(): FocusState {
  if (session) {
    session = null
    lastTrayMinute = -1
    save()
    emit(true)
  }
  return getFocusState()
}

export function setupFocusStore(opts?: { onTrayChange?: () => void }): void {
  load()
  onTrayChange = opts?.onTrayChange ?? null
  const tickMs = Number(process.env.ISLAND_FOCUS_TICK_MS) || 1000
  timer = setInterval(tick, tickMs)

  ipcMain.handle('focus:get-state', () => {
    if (ensureDay()) {
      save()
      emit(true)
    }
    return getFocusState()
  })

  ipcMain.handle('focus:start', (_e, minutes: unknown) => {
    const durationMin = normalizeDuration(minutes)
    if (durationMin === null) return getFocusState()
    return startFocus(durationMin)
  })

  ipcMain.handle('focus:pause', () => pauseFocus())

  ipcMain.handle('focus:resume', () => resumeFocus())

  ipcMain.handle('focus:cancel', () => cancelFocus())

  ipcMain.handle('focus:drink', () => {
    ensureDay()
    water.cups = Math.min(99, water.cups + 1)
    water.lastRemindedAt = Date.now()
    save()
    emit(true)
    return getFocusState()
  })

  ipcMain.handle('focus:set-water', (_e, enabled: unknown, interval: unknown) => {
    ensureDay()
    const wasEnabled = water.enabled
    water.enabled = enabled === true
    water.intervalMin = normalizeInterval(interval)
    if (water.enabled && !wasEnabled) {
      // 每次重新打开都从此刻计时：否则关了一上午再打开，会按旧的 lastRemindedAt
      // 立刻弹一条（独立验收提出的待确认行为，2026-12-13 定为从打开时刻重新算）
      water.lastRemindedAt = Date.now()
    }
    save()
    emit(true)
    return getFocusState()
  })

  // 启动时如果已有会话，把托盘分钟数初始化，第一次 tick 前菜单就能显示正确文案
  lastTrayMinute = session ? Math.ceil(remainingNow() / 60_000) : -1
  // timer 只用于兜底；app 退出时进程结束，不需要显式清理
  void timer
}
