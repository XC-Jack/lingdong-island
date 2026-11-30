import { app, ipcMain } from 'electron'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { getPrefs } from './prefsStore'
import type { ScheduleRemindEvery, ScheduleRepeat } from '../shared/types'
import { SCHEDULE_REPEATS } from '../shared/types'

/**
 * 日程（M8 → US-014 跨天；SPEC-schedule-repeat-remind 重复提醒；SPEC-repeat-schedule 重复日程）。
 *
 * - 每条：{ id, text, day: 'YYYY-MM-DD', time: 'HH:mm' | null, done, reminded, lastRemindedAt,
 *   repeat, repeatUntil, repeatDay, createdAt }
 * - day 是日程归属的日期；旧数据（没有 day 字段）在首次启动时迁移到「迁移当天」
 * - time 为空 = 当天无具体时间；有时到点前触发提醒（Electron Notification）
 * - 到点后若仍未勾掉，按设置里的全局间隔（scheduleRemindEvery）继续补提醒
 * - 重复日程：日期过了就滚到下一个匹配日，完成/提醒状态重置（不生成历史条目）
 * - 持久化到 userData\schedule.json，与待办/置物架同模式
 * - 提醒只在日程自己那一天触发，lastRemindedAt 持久化防重复弹
 */

export interface ScheduleItem {
  id: string
  text: string
  day: string // 'YYYY-MM-DD'
  time: string | null // 'HH:mm' 24 小时制，null = 无具体时间
  done: boolean
  reminded: boolean
  /** 上次提醒的毫秒时间戳；null = 还没提醒过。旧数据缺字段按 null（SPEC-schedule-repeat-remind） */
  lastRemindedAt: number | null
  /** 重复规则；旧数据缺字段按 'none'（SPEC-repeat-schedule） */
  repeat: ScheduleRepeat
  /** 重复结束日期（含当天）；null = 不限 */
  repeatUntil: string | null
  /** 每月重复锚定的几号（1-31）；只有 monthly 有值，防止 1/31 → 2/28 之后变成 3/28 */
  repeatDay: number | null
  createdAt: number
}

let items: ScheduleItem[] = []
let timer: ReturnType<typeof setInterval> | null = null

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

function filePath(): string {
  return join(app.getPath('userData'), 'schedule.json')
}

/** 本地时间的 'YYYY-MM-DD'（不能用 toISOString，那是 UTC，会差一天） */
function dayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function load(): void {
  let raw: { items?: unknown }
  try {
    raw = JSON.parse(readFileSync(filePath(), 'utf8'))
  } catch {
    items = []
    return
  }
  const list = Array.isArray(raw.items) ? (raw.items as Partial<ScheduleItem>[]) : []
  const today = dayKey()
  let migrated = 0
  items = list.map((it) => {
    const okDay = typeof it.day === 'string' && DAY_RE.test(it.day)
    if (!okDay) migrated += 1
    const rep: ScheduleRepeat = SCHEDULE_REPEATS.includes(it.repeat as ScheduleRepeat)
      ? (it.repeat as ScheduleRepeat)
      : 'none'
    return {
      id: String(it.id ?? randomUUID()),
      text: String(it.text ?? ''),
      day: okDay ? (it.day as string) : today,
      time: typeof it.time === 'string' ? it.time : null,
      done: Boolean(it.done),
      reminded: Boolean(it.reminded),
      lastRemindedAt: typeof it.lastRemindedAt === 'number' ? it.lastRemindedAt : null,
      repeat: rep,
      repeatUntil:
        rep !== 'none' && typeof it.repeatUntil === 'string' && DAY_RE.test(it.repeatUntil)
          ? it.repeatUntil
          : null,
      repeatDay:
        rep === 'monthly' && typeof it.repeatDay === 'number' && it.repeatDay >= 1 && it.repeatDay <= 31
          ? it.repeatDay
          : null,
      createdAt: typeof it.createdAt === 'number' ? it.createdAt : Date.now(),
    }
  })
  if (migrated > 0) {
    // 迁移前先把原文件整份留底，出问题可以人工找回
    const stamp = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\..+$/, '')
      .replace('T', '-')
    try {
      copyFileSync(filePath(), `${filePath()}.bak-${stamp}`)
    } catch {
      /* 备份失败不阻断迁移：内存里的数据仍可用，下一次写盘会落新格式 */
    }
    save()
    console.log(`[schedule] 已迁移 ${migrated} 条旧日程到日期字段，备份 schedule.json.bak-${stamp}`)
  }
}

function save(): void {
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(filePath(), JSON.stringify({ items }, null, 2), 'utf8')
}

/** 当前时刻的 'HH:mm' */
function nowHm(): string {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * 按重复规则算下一个日期（SPEC-repeat-schedule）。
 *
 * 纯函数：不读写文件，供 `scripts/verify-repeat-schedule.mjs` 从源码抽取执行。
 * - daily：+1 天；weekly：+7 天
 * - monthly：下个月的同一天；目标月没有这一天时取该月最后一天。
 *   `repeatDay` 是创建时锚定的几号（如 31），这样 1/31 → 2/28 之后还能回到 3/31。
 */
export function nextRepeatDay(
  day: string,
  repeat: ScheduleRepeat,
  repeatDay: number | null
): string {
  const [y, m, d] = day.split('-').map(Number)
  if (repeat === 'daily') return dayKey(new Date(y, m - 1, d + 1))
  if (repeat === 'weekly') return dayKey(new Date(y, m - 1, d + 7))
  // monthly：m 是 1-12；下一个月的 0-based 索引就是 m
  const anchor = repeatDay ?? d
  const ty = m === 12 ? y + 1 : y
  const tm0 = m === 12 ? 0 : m
  const last = new Date(ty, tm0 + 1, 0).getDate()
  return dayKey(new Date(ty, tm0, Math.min(anchor, last)))
}

/**
 * 把日期已经过去的重复日程滚到下一个匹配日（SPEC-repeat-schedule）。
 *
 * 只保留「当前这一次」：不生成历史条目，滚动时把 done / reminded / lastRemindedAt 清零，
 * 新的一天从干净状态开始。超过结束日期就停止重复（repeat 置 none），条目留在最后一次的日期。
 * 返回值表示有没有改动，调用方据此决定是否写盘。
 */
export function rollRepeats(today: string): boolean {
  let changed = false
  for (const it of items) {
    if (it.repeat === 'none') continue
    // 旧数据没有 repeatDay 时，用滚动前那一天的几号当锚点（之后保持不变）
    const anchor = it.repeatDay ?? Number(it.day.slice(8, 10))
    let guard = 0
    while (it.day < today && guard++ < 5000) {
      const nxt = nextRepeatDay(it.day, it.repeat, anchor)
      if (it.repeatUntil && nxt > it.repeatUntil) {
        it.repeat = 'none'
        it.repeatUntil = null
        it.repeatDay = null
        changed = true
        break
      }
      it.day = nxt
      it.done = false
      it.reminded = false
      it.lastRemindedAt = null
      it.repeatDay = it.repeat === 'monthly' ? anchor : null
      changed = true
    }
  }
  return changed
}

/**
 * 判断一条日程此刻该不该弹提醒、是首次还是补提醒（SPEC-schedule-repeat-remind）。
 *
 * 纯函数：不读写文件、不弹通知，便于 `scripts/verify-schedule-remind.mjs` 从源码抽取执行。
 * 条件：有时间、未完成、是今天、时间已到；再用 lastRemindedAt 与全局间隔判断首次/补。
 * 旧数据没有 lastRemindedAt（只有 reminded=true）时，把「当天该条时间的到点时刻」
 * 当作上次提醒时间，避免升级瞬间把所有旧日程一次性重弹一遍。
 */
export type RemindDecision = 'first' | 'repeat' | 'none'

export function remindDecision(
  it: ScheduleItem,
  hm: string,
  today: string,
  nowMs: number,
  everyMinutes: number
): RemindDecision {
  if (!it.time || it.done) return 'none'
  if (it.day !== today) return 'none'
  if (it.time > hm) return 'none'
  if (typeof it.lastRemindedAt === 'number') {
    if (everyMinutes > 0 && nowMs - it.lastRemindedAt >= everyMinutes * 60_000) return 'repeat'
    return 'none'
  }
  if (it.reminded) {
    const [h, m] = it.time.split(':').map(Number)
    const due = new Date(nowMs)
    due.setHours(h, m, 0, 0)
    if (everyMinutes > 0 && nowMs - due.getTime() >= everyMinutes * 60_000) return 'repeat'
    return 'none'
  }
  return 'first'
}

/** 到点提醒；未完成的按全局间隔补提醒（间隔 0 = 只提醒一次） */
function remindDue(): void {
  const now = new Date()
  const hm = nowHm()
  const today = dayKey()
  const nowMs = now.getTime()
  const every: ScheduleRemindEvery = getPrefs().scheduleRemindEvery ?? 10
  // 先滚重复日程：跨天后它们要变成「今天」的条目才谈得上提醒（SPEC-repeat-schedule）
  let changed = rollRepeats(today)
  for (const it of items) {
    const decision = remindDecision(it, hm, today, nowMs, every)
    if (decision === 'none') continue
    it.reminded = true
    it.lastRemindedAt = nowMs
    changed = true
    // e2e 专用：不真的弹系统通知，只验证计时与落盘（生产不设）
    if (process.env.ISLAND_NO_SCHEDULE_NOTIFY === '1') continue
    try {
      // 动态 import 避免测试环境无窗口时报错
      const { Notification } = require('electron') as typeof import('electron')
      if (Notification.isSupported()) {
        new Notification({
          title: `日程提醒：${it.text}`,
          body:
            decision === 'repeat'
              ? `还没完成：日程 ${it.time} 已到`
              : it.time === hm
                ? `现在是 ${it.time}，该做这件事了`
                : `日程 ${it.time} 已到`,
          silent: false,
        }).show()
      }
    } catch {
      /* 通知失败不影响数据 */
    }
  }
  if (changed) save()
}

/**
 * 新增一条日程（`schedule:add` 与「快速记一条」共用，SPEC-quick-capture）。
 * 文本 trim 后为空返回 null、不写盘；其余字段的规范化规则见各参数注释。
 */
export function addScheduleItem(
  text: string,
  time: string | null,
  day?: string | null,
  repeat?: unknown,
  repeatUntil?: unknown
): ScheduleItem | null {
  const t = String(text ?? '').trim()
  if (!t) return null
  // time 规范化：接受 'HH:mm'，其它/null 一律存 null
  const norm = typeof time === 'string' && /^\d{1,2}:\d{2}$/.test(time.trim())
    ? time.trim().padStart(5, '0')
    : null
  // day 规范化：接受 'YYYY-MM-DD'，其它/缺省一律落到今天
  const d = typeof day === 'string' && DAY_RE.test(day.trim()) ? day.trim() : dayKey()
  const rep: ScheduleRepeat = SCHEDULE_REPEATS.includes(repeat as ScheduleRepeat)
    ? (repeat as ScheduleRepeat)
    : 'none'
  const rawUntil = typeof repeatUntil === 'string' && DAY_RE.test(repeatUntil.trim())
    ? repeatUntil.trim()
    : null
  // 不重复 / 结束日期早于开始日：都按「不设结束」处理
  const until = rep === 'none' || (rawUntil !== null && rawUntil < d) ? null : rawUntil
  const it: ScheduleItem = {
    id: randomUUID(),
    text: t,
    day: d,
    time: norm,
    done: false,
    reminded: false,
    lastRemindedAt: null,
    repeat: rep,
    repeatUntil: until,
    repeatDay: rep === 'monthly' ? Number(d.slice(8, 10)) : null,
    createdAt: Date.now()
  }
  items.push(it)
  save()
  return it
}

export function setupScheduleStore(): void {
  load()
  // 每分钟检查一次提醒；对齐到整分（setInterval 从启动时刻起算，误差最多一个周期）。
  // ISLAND_SCHEDULE_TICK_MS 只给 e2e 缩短周期用（生产不设），否则补提醒测试要等分钟级。
  const tickMs = Number(process.env.ISLAND_SCHEDULE_TICK_MS) || 60_000
  timer = setInterval(remindDue, tickMs)

  ipcMain.handle('schedule:list', () => {
    // 顺手滚一次重复日程：跨天后用户打开列表就能看到今天的这一条
    if (rollRepeats(dayKey())) save()
    return items
  })
  ipcMain.handle(
    'schedule:add',
    (
      _e,
      text: string,
      time: string | null,
      day?: string | null,
      repeat?: unknown,
      repeatUntil?: unknown
    ) => {
      addScheduleItem(text, time, day, repeat, repeatUntil)
      return items
    }
  )
  ipcMain.handle('schedule:toggle', (_e, id: string) => {
    const it = items.find((i) => i.id === id)
    if (it) it.done = !it.done
    save()
    return items
  })
  ipcMain.handle('schedule:remove', (_e, id: string) => {
    items = items.filter((i) => i.id !== id)
    save()
    return items
  })
  // 清除某一天已完成的日程（SPEC-clear-completed-todos）：只删该 day 且 done 的条目；
  // 别的日期、未完成的都不动。day 不合法时原样返回、不写盘。
  // 重复日程即使今天完成了也不删（SPEC-repeat-schedule）：明天还要用。
  ipcMain.handle('schedule:clear-done-day', (_e, day: unknown) => {
    const d = typeof day === 'string' && DAY_RE.test(day.trim()) ? day.trim() : null
    if (!d) return items
    const next = items.filter((i) => !(i.day === d && i.done && i.repeat === 'none'))
    if (next.length !== items.length) {
      items = next
      save()
    }
    return items
  })
  // 编辑日程：payload 里给哪个字段改哪个；text/time/day 分别按 add 的规则规范化。
  // 改 time 或 day 时把 reminded 重置 —— 改了「什么时候提醒」，旧的已提醒标记必须作废，
  // 否则日程到了新时间不会弹提醒。只改文字不动提醒标记，避免重复弹。
  ipcMain.handle('schedule:edit', (_e, id: string, payload: unknown) => {
    const it = items.find((i) => i.id === id)
    if (!it) return items
    const p = (payload ?? {}) as {
      text?: unknown
      time?: unknown
      day?: unknown
      repeat?: unknown
      repeatUntil?: unknown
    }
    // 重复规则变了也要把提醒标记作废：规则变了，下一次提醒从新规则重新算
    let repeatChanged = false
    if (p.text !== undefined) {
      const t = String(p.text ?? '').trim()
      if (t) it.text = t // 空文本视为取消编辑，不误清内容
    }
    if (p.time !== undefined) {
      const norm = typeof p.time === 'string' && /^\d{1,2}:\d{2}$/.test(p.time.trim())
        ? p.time.trim().padStart(5, '0')
        : null
      if (norm !== it.time) {
        it.time = norm
        it.reminded = false
        it.lastRemindedAt = null // 改了提醒时间，重新从新时间开始计时（SPEC-schedule-repeat-remind）
      }
    }
    if (p.day !== undefined) {
      const d = typeof p.day === 'string' && DAY_RE.test(p.day.trim()) ? p.day.trim() : null
      if (d && d !== it.day) {
        it.day = d
        it.reminded = false
        it.lastRemindedAt = null // 改到别的日期，重新计时（SPEC-schedule-repeat-remind）
        // 每月重复跟着新的几号走
        if (it.repeat === 'monthly') it.repeatDay = Number(d.slice(8, 10))
      }
    }
    if (p.repeat !== undefined) {
      const rep: ScheduleRepeat = SCHEDULE_REPEATS.includes(p.repeat as ScheduleRepeat)
        ? (p.repeat as ScheduleRepeat)
        : 'none'
      if (rep !== it.repeat) {
        it.repeat = rep
        repeatChanged = true
      }
      if (rep === 'none') {
        it.repeatUntil = null
        it.repeatDay = null
      }
    }
    if (p.repeatUntil !== undefined) {
      const u =
        typeof p.repeatUntil === 'string' && DAY_RE.test(p.repeatUntil.trim())
          ? p.repeatUntil.trim()
          : null
      if (u !== it.repeatUntil) {
        it.repeatUntil = u
        repeatChanged = true
      }
    }
    if (repeatChanged) {
      // 规则变了：锚定几号按当前日期重算；结束日期早于当天就不设
      it.repeatDay = it.repeat === 'monthly' ? Number(it.day.slice(8, 10)) : null
      if (it.repeat !== 'none' && it.repeatUntil !== null && it.repeatUntil < it.day) {
        it.repeatUntil = null
      }
      it.reminded = false
      it.lastRemindedAt = null
    }
    save()
    return items
  })
}

export function stopScheduleStore(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

/**
 * 把导入的日程合并进本机列表（SPEC-data-import）。
 *
 * 与待办不同，日程有内存态 `items`（提醒检查每分钟读它），所以合并必须落在 `items` 上、
 * 再 save()——直接写文件会让下一次 `schedule:add` 用旧内存把导入结果覆盖掉。
 *
 * 去重：同 id 或同内容指纹（`text|day|time`）都跳过。指纹不带 done/reminded，
 * 因为「同一件事同一天同一时刻」就是同一条，完成状态差异不该让它重复进来。
 */
export function mergeSchedule(
  incoming: ScheduleItem[]
): { list: ScheduleItem[]; added: number; skipped: number } {
  const fp = (it: ScheduleItem): string => `${it.text}|${it.day}|${it.time ?? ''}`
  const seenIds = new Set(items.map((i) => i.id))
  const seenFps = new Set(items.map(fp))
  let added = 0
  let skipped = 0
  for (const it of incoming) {
    if (seenIds.has(it.id) || seenFps.has(fp(it))) {
      skipped += 1
      continue
    }
    items.push(it)
    seenIds.add(it.id)
    seenFps.add(fp(it))
    added += 1
  }
  if (added > 0) save()
  return { list: items, added, skipped }
}
