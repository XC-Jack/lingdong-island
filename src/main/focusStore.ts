import { app, BrowserWindow, ipcMain, Notification } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  FocusAlert,
  FocusAlertKind,
  FocusDuration,
  FocusReminder,
  FocusReminderKind,
  FocusSession,
  FocusState,
  FocusWaterState,
  WaterInterval
} from '../shared/types'
import {
  DEFAULT_WATER_INTERVAL,
  FOCUS_DURATIONS,
  MAX_REMINDERS,
  REMINDER_KINDS,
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
  reminders: FocusReminder[]
}

let session: FocusSession | null = null
let water: FocusWaterState = defaultWater()
let reminders: FocusReminder[] = []
/** 待确认的闹钟式提醒（SPEC-focus-alarm-alert）：只在内存，不落盘 */
let alerts: FocusAlert[] = []
let timer: ReturnType<typeof setInterval> | null = null
/** 托盘刷新回调：由 index.ts 注入；只在「分钟数变化」或状态变化时调用，避免每秒重建菜单 */
let onTrayChange: (() => void) | null = null
/** 提醒队列变化回调：由 index.ts 注入，用来显示 / 隐藏置顶提醒窗 */
let onAlertsChange: ((alerts: FocusAlert[]) => void) | null = null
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
    present: true,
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
    // 旧数据没有 present 字段：默认仍在列表里
    present: src.present !== false,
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

/** 提醒名称：trim 后 1–20 字，空名回落「提醒」 */
function normalizeName(v: unknown): string {
  const s = typeof v === 'string' ? v.trim().slice(0, 20) : ''
  return s || '提醒'
}

function normalizeReminderKind(v: unknown): FocusReminderKind {
  return typeof v === 'string' && (REMINDER_KINDS as readonly string[]).includes(v)
    ? (v as FocusReminderKind)
    : 'remind'
}

function normalizeReminders(raw: unknown): FocusReminder[] {
  if (!Array.isArray(raw)) return []
  const today = dayKey()
  const out: FocusReminder[] = []
  const ids = new Set<string>()
  for (const item of raw) {
    if (out.length >= MAX_REMINDERS) break
    if (!item || typeof item !== 'object') continue
    const src = item as Record<string, unknown>
    const id = typeof src.id === 'string' ? src.id.trim().slice(0, 40) : ''
    if (!id || ids.has(id)) continue
    ids.add(id)
    const sameDay = src.day === today
    const kind = normalizeReminderKind(src.kind)
    const rawCount =
      typeof src.count === 'number' && Number.isFinite(src.count)
        ? Math.min(99, Math.max(0, Math.floor(src.count)))
        : 0
    out.push({
      id,
      name: normalizeName(src.name),
      kind,
      intervalMin: normalizeInterval(src.intervalMin),
      enabled: src.enabled === true,
      lastRemindedAt:
        sameDay && typeof src.lastRemindedAt === 'number' && Number.isFinite(src.lastRemindedAt)
          ? src.lastRemindedAt
          : null,
      day: today,
      // 记录型才有次数；跨天归零。提醒型恒 0
      count: kind === 'record' && sameDay ? rawCount : 0,
      // 提醒型才有当天完成标记；跨天清空（次日自动恢复）
      doneDay: kind === 'remind' && sameDay && src.doneDay === today ? today : null
    })
  }
  return out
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
    reminders = normalizeReminders(raw.reminders)
    // 归一化会清掉过期会话、跨天杯数；立刻写回，文件里不再留着已被逻辑丢弃的旧状态
    save()
  } catch {
    session = null
    water = defaultWater()
    reminders = []
  }
}

function save(): void {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const data: FocusFile = { session, water, reminders }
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
  return {
    session,
    remainingMs: remainingNow(),
    water: { ...water },
    reminders: reminders.map((r) => ({ ...r })),
    alerts: alerts.map((a) => ({ ...a }))
  }
}

/** 通知主进程里的提醒窗显示 / 隐藏（队列为空时隐藏） */
function syncAlerts(): void {
  onAlertsChange?.(alerts.map((a) => ({ ...a })))
}

/**
 * 把一条提醒放进待确认队列（闹钟式提醒，SPEC-focus-alarm-alert）。
 * 同一来源已在响铃时不重复入队；标题 / 正文沿用原有系统通知的文案。
 */
function pushAlert(
  kind: FocusAlertKind,
  title: string,
  body: string,
  actionLabel: string,
  reminderId: string | null = null,
  durationMin: FocusDuration | null = null
): void {
  if (alerts.some((a) => a.kind === kind && a.reminderId === reminderId)) return
  alerts.push({
    id: randomUUID(),
    kind,
    title,
    body,
    actionLabel,
    reminderId,
    durationMin,
    createdAt: Date.now()
  })
  syncAlerts()
}

/** 按条件移出待确认提醒（停用 / 移除 / 已完成 / 点系统通知时用），返回是否有变化 */
function clearAlerts(pred: (a: FocusAlert) => boolean): boolean {
  const before = alerts.length
  alerts = alerts.filter((a) => !pred(a))
  const changed = alerts.length !== before
  if (changed) syncAlerts()
  return changed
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

function notify(title: string, body: string, onClick?: () => void): void {
  // e2e 专用：只验证状态与落盘，不弹真实通知（生产不设）
  if (process.env.ISLAND_NO_FOCUS_NOTIFY === '1') return
  try {
    if (Notification.isSupported()) {
      const n = new Notification({ title, body })
      if (onClick) n.on('click', onClick)
      n.show()
    }
  } catch {
    /* 通知失败不影响计时 */
  }
}

/** 跨天：杯数与各提醒计时归零（日期按本地时区） */
function ensureDay(): boolean {
  const today = dayKey()
  let changed = false
  if (water.day !== today) {
    water.day = today
    water.cups = 0
    water.lastRemindedAt = null
    changed = true
  }
  for (const r of reminders) {
    if (r.day !== today) {
      r.day = today
      r.lastRemindedAt = null
      r.count = 0
      r.doneDay = null
      changed = true
    }
  }
  return changed
}

function finishFocus(): void {
  if (!session) return
  const done = session.durationMin
  session = null
  lastTrayMinute = -1
  save()
  const body = `你完成了 ${done} 分钟专注，休息一下。`
  notify('专注结束', body)
  // 闹钟式提醒（SPEC-focus-alarm-alert）：系统通知之外再弹置顶提醒窗并循环响铃，点「知道了」才停
  // 2026-12-22（SPEC-focus-alert-restart）：带上刚结束的时长，供「重新计时」再开一轮
  pushAlert('focus', '专注结束', body, '知道了', null, done)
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
  if (!water.present || !water.enabled) return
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
  const body = `距离上次喝水已经 ${water.intervalMin} 分钟，起来接杯水吧。`
  notify('该喝水了', body)
  pushAlert('water', '该喝水了', body, '已完成')
  emit(true)
}

/** 其它提醒到点检查：与喝水同一时间窗；点通知即视为完成并重新计时 */
function checkReminders(): void {
  const hour = currentHour()
  if (hour < 8 || hour >= 22) return
  const today = dayKey()
  let changed = false
  for (const r of reminders) {
    if (!r.enabled) continue
    // 提醒型当天已完成：当天不再弹（次日 ensureDay 清掉 doneDay 恢复）
    if (r.kind === 'remind' && r.doneDay === today) continue
    if (r.lastRemindedAt === null) {
      r.lastRemindedAt = Date.now()
      changed = true
      continue
    }
    if (Date.now() - r.lastRemindedAt < r.intervalMin * 60_000) continue
    r.lastRemindedAt = Date.now()
    changed = true
    const id = r.id
    const body = `距离上次已经 ${r.intervalMin} 分钟，该${r.name}了。`
    notify(r.name, body, () => resetReminder(id))
    pushAlert('reminder', r.name, body, '已完成', id)
  }
  if (changed) {
    save()
    emit(true)
  }
}

/**
 * 把一条提醒标记完成（点通知、设置页「已完成」、提醒窗主按钮共用）：
 * 按类型——记录型 count + 1 并重新计时；提醒型标记今天已完成（当天不再弹，次日恢复）。
 * 同时消掉它正在响铃的提醒。
 */
function resetReminder(id: string): FocusState {
  const r = reminders.find((x) => x.id === id)
  if (r) {
    ensureDay()
    const today = dayKey()
    r.lastRemindedAt = Date.now()
    r.day = today
    if (r.kind === 'record') {
      r.count = Math.min(99, r.count + 1)
    } else {
      r.doneDay = today
    }
    save()
  }
  const cleared = clearAlerts((a) => a.kind === 'reminder' && a.reminderId === id)
  if (r || cleared) emit(true)
  return getFocusState()
}

/** 点提醒窗主按钮：移出该条队列；喝水算喝了一杯，其它提醒按类型标记完成，专注只消掉提醒 */
export function ackAlert(id: string): FocusState {
  const target = alerts.find((a) => a.id === id)
  if (!target) return getFocusState()
  alerts = alerts.filter((a) => a.id !== id)
  ensureDay()
  if (target.kind === 'water') {
    water.cups = Math.min(99, water.cups + 1)
    water.lastRemindedAt = Date.now()
    water.day = dayKey()
    save()
  } else if (target.kind === 'reminder' && target.reminderId) {
    const r = reminders.find((x) => x.id === target.reminderId)
    if (r) {
      const today = dayKey()
      r.lastRemindedAt = Date.now()
      r.day = today
      if (r.kind === 'record') r.count = Math.min(99, r.count + 1)
      else r.doneDay = today
      save()
    }
  }
  syncAlerts()
  emit(true)
  return getFocusState()
}

/**
 * 点提醒窗「重新计时」（SPEC-focus-alert-restart，2026-12-22）：
 * 移出该条队列并停铃；喝水只从现在重新算一个间隔、杯数不变；其它提醒重新计时（不计数、不标完成）；
 * 专注结束且当前没有进行中的会话时，按原时长再开一轮专注。
 */
export function restartAlert(id: string): FocusState {
  const target = alerts.find((a) => a.id === id)
  if (!target) return getFocusState()
  alerts = alerts.filter((a) => a.id !== id)
  ensureDay()
  if (target.kind === 'water') {
    water.lastRemindedAt = Date.now()
    water.day = dayKey()
    save()
  } else if (target.kind === 'reminder' && target.reminderId) {
    const r = reminders.find((x) => x.id === target.reminderId)
    if (r) {
      r.lastRemindedAt = Date.now()
      r.day = dayKey()
      save()
    }
  }
  syncAlerts()
  if (target.kind === 'focus' && target.durationMin && !session) {
    return startFocus(target.durationMin)
  }
  emit(true)
  return getFocusState()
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
  checkReminders()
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

export function setupFocusStore(opts?: {
  onTrayChange?: () => void
  onAlertsChange?: (alerts: FocusAlert[]) => void
}): void {
  load()
  // 提醒队列只在内存（SPEC-focus-alarm-alert）：启动时不恢复旧响铃
  alerts = []
  onTrayChange = opts?.onTrayChange ?? null
  onAlertsChange = opts?.onAlertsChange ?? null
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
    if (!water.present) return getFocusState()
    water.cups = Math.min(99, water.cups + 1)
    water.lastRemindedAt = Date.now()
    // 在设置页点「喝了一杯」等于把这次喝水提醒完成掉，顺手消掉正在响铃的喝水提醒
    clearAlerts((a) => a.kind === 'water')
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
    if (!water.enabled) clearAlerts((a) => a.kind === 'water')
    save()
    emit(true)
    return getFocusState()
  })

  // 喝水行的移除 / 加回（2026-12-13 用户要求：喝水与其它提醒同构，末尾也要有 ×）。
  // 只改 present，不动杯子数；加回时默认开启并从此刻计时。
  ipcMain.handle('focus:water-set-present', (_e, present: unknown) => {
    ensureDay()
    const want = present === true
    if (want && !water.present) {
      water.present = true
      water.enabled = true
      water.lastRemindedAt = Date.now()
      water.day = dayKey()
    } else if (!want && water.present) {
      water.present = false
      water.enabled = false
      clearAlerts((a) => a.kind === 'water')
    }
    save()
    emit(true)
    return getFocusState()
  })

  ipcMain.handle('focus:reminder-add', (_e, name: unknown, interval: unknown, kind: unknown) => {
    if (reminders.length >= MAX_REMINDERS) return getFocusState()
    const label = normalizeName(name)
    // 同名（含「喝水」）不允许重复加，避免列表里出现两条一模一样的提醒
    if (label === '喝水' || reminders.some((r) => r.name === label)) return getFocusState()
    reminders.push({
      id: randomUUID(),
      name: label,
      kind: normalizeReminderKind(kind),
      intervalMin: normalizeInterval(interval),
      enabled: true,
      // 新增即开启，从此刻计时；否则第一次 tick 也会补上，这里写清楚更直观
      lastRemindedAt: Date.now(),
      day: dayKey(),
      count: 0,
      doneDay: null
    })
    save()
    emit(true)
    return getFocusState()
  })

  ipcMain.handle('focus:reminder-update', (_e, id: unknown, patch: unknown) => {
    const r = typeof id === 'string' ? reminders.find((x) => x.id === id) : undefined
    if (!r || !patch || typeof patch !== 'object') return getFocusState()
    const p = patch as Record<string, unknown>
    if (typeof p.name === 'string') r.name = normalizeName(p.name)
    if (p.intervalMin !== undefined) r.intervalMin = normalizeInterval(p.intervalMin)
    if (typeof p.enabled === 'boolean') {
      const wasEnabled = r.enabled
      r.enabled = p.enabled
      // 从关到开：从此刻重新计时，和喝水同一口径；提醒型顺手清掉当天完成标记，重新启用即重新开始
      if (r.enabled && !wasEnabled) {
        r.lastRemindedAt = Date.now()
        r.day = dayKey()
        r.doneDay = null
      }
      // 关掉提醒：它正在响铃的提醒也一起消掉，否则窗口会一直响一条已停用的提醒
      if (!r.enabled) clearAlerts((a) => a.kind === 'reminder' && a.reminderId === r.id)
    }
    save()
    emit(true)
    return getFocusState()
  })

  ipcMain.handle('focus:reminder-remove', (_e, id: unknown) => {
    if (typeof id === 'string') {
      reminders = reminders.filter((x) => x.id !== id)
      clearAlerts((a) => a.kind === 'reminder' && a.reminderId === id)
    }
    save()
    emit(true)
    return getFocusState()
  })

  ipcMain.handle('focus:reminder-reset', (_e, id: unknown) =>
    resetReminder(typeof id === 'string' ? id : '')
  )

  // 提醒窗主按钮（SPEC-focus-alarm-alert）：知道了 / 已完成
  ipcMain.handle('focus:alert-ack', (_e, id: unknown) =>
    ackAlert(typeof id === 'string' ? id : '')
  )

  // 提醒窗次按钮（SPEC-focus-alert-restart）：重新计时
  ipcMain.handle('focus:alert-restart', (_e, id: unknown) =>
    restartAlert(typeof id === 'string' ? id : '')
  )

  // 启动时如果已有会话，把托盘分钟数初始化，第一次 tick 前菜单就能显示正确文案
  lastTrayMinute = session ? Math.ceil(remainingNow() / 60_000) : -1
  // timer 只用于兜底；app 退出时进程结束，不需要显式清理
  void timer
}
