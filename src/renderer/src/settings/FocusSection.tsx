import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  FocusDuration,
  FocusReminder,
  FocusReminderKind,
  FocusState,
  WaterInterval
} from '../../../shared/types'
import { FOCUS_DURATIONS, MAX_REMINDERS, WATER_INTERVALS } from '../../../shared/types'

/**
 * 设置窗口「专注·喝水」分区（SPEC-focus-water / SPEC-habit-reminders）。
 *
 * 计时与提醒的真相都在主进程 `focusStore.ts`：这里只负责发命令和画状态。
 * 主进程每秒推一次 `focus:changed`，所以倒计时能走秒；暂停时推的是冻结的剩余时间。
 * 2026-12-13 第二轮反馈后把「喝水」和「其它提醒」合成同一个「定时提醒」卡片：
 * 两类提醒共用一行式布局与间隔步进器，避免两套控件观感不一致。
 */

function fmt(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

/** 本地日期 'YYYY-MM-DD'（与主进程 dayKey 同口径，不用 toISOString 以免差一天） */
function localDayKey(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 提醒行副标题：把「点已完成 / 点通知」的效果显性化。
 * 之前只显示「启用中」，重置计时后界面毫无变化，用户以为按钮没反应（2026-12-13 反馈）。
 * 2026-12-22（SPEC-reminder-kinds）：提醒型当天完成显示「今天已完成」；记录型带当天次数。
 */
function reminderHint(r: FocusReminder, now: number): string {
  if (!r.enabled) return '已关闭'
  if (r.kind === 'remind' && r.doneDay === localDayKey(new Date(now))) {
    return '今天已完成，明天自动恢复'
  }
  const prefix = r.kind === 'record' ? `今天已记录 ${r.count} 次 · ` : ''
  if (r.lastRemindedAt === null) return `${prefix}等待计时`
  // now 每 5 秒才刷新一次，刚点完「已完成」时 now 可能比 lastRemindedAt 旧几秒，
  // 不夹一下会显示「约 91 分钟」这种超过间隔的怪数字
  const left = Math.min(
    r.intervalMin * 60_000,
    r.lastRemindedAt + r.intervalMin * 60_000 - now
  )
  if (left > 0) return `${prefix}距下次约 ${Math.ceil(left / 60_000)} 分钟`
  const hour = new Date(now).getHours()
  const tail = hour >= 8 && hour < 22 ? '即将提醒' : '08:00 后提醒'
  return `${prefix}${tail}`
}

/** 间隔步进器：在 30/45/60/90/120 里前后切换，不弹原生下拉框 */
function IntervalPicker(props: {
  value: WaterInterval
  label: string
  onChange: (v: WaterInterval) => void
  nextData?: string
  prevData?: string
}): ReactElement {
  const idx = WATER_INTERVALS.indexOf(props.value)
  return (
    <div className="focus-interval" role="group" aria-label={props.label}>
      <button
        type="button"
        className="focus-interval-btn"
        aria-label={`缩短${props.label}`}
        data-interval-prev={props.prevData}
        disabled={idx <= 0}
        onClick={() => props.onChange(WATER_INTERVALS[Math.max(0, idx - 1)])}
      >
        ‹
      </button>
      <span className="focus-interval-val">{props.value} 分钟</span>
      <button
        type="button"
        className="focus-interval-btn"
        aria-label={`延长${props.label}`}
        data-interval-next={props.nextData}
        disabled={idx >= WATER_INTERVALS.length - 1}
        onClick={() =>
          props.onChange(WATER_INTERVALS[Math.min(WATER_INTERVALS.length - 1, idx + 1)])
        }
      >
        ›
      </button>
    </div>
  )
}

export default function FocusSection(): ReactElement {
  const [state, setState] = useState<FocusState | null>(null)
  const [draftName, setDraftName] = useState('')
  // 自定义添加时的类型选择（SPEC-reminder-kinds）：默认提醒型
  const [draftKind, setDraftKind] = useState<FocusReminderKind>('remind')
  // 点「已完成」后短暂显示确认文案：即使离上次提醒不到一分钟，也让点击有明确反馈
  const [doneFlashId, setDoneFlashId] = useState<string | null>(null)
  // 设置页打开期间让「距下次约 X 分钟」跟着走：主进程不按秒推提醒状态
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!doneFlashId) return
    const t = setTimeout(() => setDoneFlashId(null), 1600)
    return () => clearTimeout(t)
  }, [doneFlashId])
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    let alive = true
    window.island
      .focusGetState()
      .then((s) => {
        if (alive) setState(s)
      })
      .catch(() => {
        /* 读不到就保持读取中 */
      })
    const off = window.island.onFocusChanged((s) => setState(s))
    return () => {
      alive = false
      off()
    }
  }, [])

  const start = (m: FocusDuration): void => {
    window.island
      .focusStart(m)
      .then(setState)
      .catch(() => {})
  }
  const pause = (): void => {
    window.island.focusPause().then(setState).catch(() => {})
  }
  const resume = (): void => {
    window.island.focusResume().then(setState).catch(() => {})
  }
  const cancel = (): void => {
    window.island.focusCancel().then(setState).catch(() => {})
  }
  const drink = (): void => {
    window.island.focusDrink().then(setState).catch(() => {})
  }
  const setWater = (enabled: boolean, interval: WaterInterval): void => {
    window.island
      .focusSetWater(enabled, interval)
      .then(setState)
      .catch(() => {})
  }
  const setWaterPresent = (present: boolean): void => {
    window.island
      .focusWaterSetPresent(present)
      .then(setState)
      .catch(() => {})
  }
  /** 「喝水」在添加区是恢复固定项，不进其它提醒数组（沿用原来的喝水逻辑与杯数） */
  const addReminder = (name: string, kind: FocusReminderKind = 'remind'): void => {
    const req =
      name === '喝水'
        ? window.island.focusWaterSetPresent(true)
        : window.island.focusReminderAdd(name, 60, kind)
    req.then(setState).catch(() => {})
  }
  const updateReminder = (
    r: FocusReminder,
    patch: { enabled?: boolean; intervalMin?: WaterInterval }
  ): void => {
    window.island
      .focusReminderUpdate(r.id, patch)
      .then(setState)
      .catch(() => {})
  }
  const removeReminder = (r: FocusReminder): void => {
    window.island
      .focusReminderRemove(r.id)
      .then(setState)
      .catch(() => {})
  }
  const doneReminder = (r: FocusReminder): void => {
    window.island
      .focusReminderReset(r.id)
      .then(setState)
      .catch(() => {})
    setDoneFlashId(r.id)
  }

  const session = state?.session ?? null
  const running = session !== null && session.endsAt !== null
  const paused = session !== null && session.endsAt === null
  const water = state?.water ?? null
  const reminders = state?.reminders ?? []
  const waterPresent = water?.present !== false
  const atCap = reminders.length >= MAX_REMINDERS
  const reminderNames = new Set(reminders.map((r) => r.name))
  const draft = draftName.trim()
  const draftTaken = reminderNames.has(draft) || (waterPresent && draft === '喝水')
  const canAddDraft = draft.length > 0 && !draftTaken && !atCap
  // 添加区只在还能加东西时出现：其它提醒未满 3 条，或喝水被移除后要能加回来
  const showAdd = !atCap || !waterPresent
  const addPresets = [
    ...(waterPresent ? [] : ['喝水']),
    ...(atCap ? [] : ['起身活动', '护眼休息'])
  ]

  return (
    <div className="focus-set">
      {/* ---------- 专注 ---------- */}
      <div className="set-card focus-card">
        <div className="pet-set-head">专注</div>
        {session ? (
          <div className="focus-run">
            <div className="focus-clock" data-focus-clock>
              {fmt(state?.remainingMs ?? 0)}
            </div>
            <div className="focus-sub">
              {paused ? '已暂停，继续后接着走。' : `正在专注 ${session.durationMin} 分钟，结束时弹提醒窗并响铃。`}
            </div>
            <div className="focus-actions">
              {running ? (
                <button type="button" className="focus-btn" data-focus-pause onClick={pause}>
                  暂停
                </button>
              ) : (
                <button type="button" className="focus-btn on" data-focus-resume onClick={resume}>
                  继续
                </button>
              )}
              <button type="button" className="focus-btn ghost" data-focus-cancel onClick={cancel}>
                放弃
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="focus-sub">选一个时长开始。计时中可以从托盘菜单看剩余时间，应用重启后会接着走。</div>
            <div className="focus-actions">
              {FOCUS_DURATIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="focus-btn"
                  data-focus-start={m}
                  onClick={() => start(m)}
                >
                  开始 {m} 分钟
                </button>
              ))}
            </div>
          </>
        )}
        <div className="pet-set-tip">
          结束时弹出置顶提醒窗并循环响铃，点「知道了」才停；不会自动开始下一轮。中途关掉应用再打开，未结束的会话会接着计时。
        </div>
      </div>

      {/* ---------- 定时提醒：喝水 + 其它（SPEC-habit-reminders） ---------- */}
      <div className="set-card focus-card">
        <div className="pet-set-head">定时提醒</div>
        <div className="set-hint">
          只在 08:00–22:00 提醒；到点弹出提醒窗并循环响铃。提醒型点「已完成」后当天不再弹、明天恢复；记录型点「已完成」记一次数并继续提醒；点「重新计时」只从头计时。提醒从添加或打开应用时开始计时，关机期间不计时。
        </div>

        {/* 喝水与其它提醒同构（2026-12-13 用户要求）：同样带末尾的 ×；
            删掉只隐藏这一行，杯数保留，可在添加区「＋ 喝水」加回 */}
        {waterPresent ? (
          <div className="set-row" data-water-row>
            <div className="set-row-text">
              <div className="set-label">
                喝水<span className="focus-kind-tag">记录型</span>
              </div>
              <div className="set-hint">
                今天已喝 <span data-water-cups>{water?.cups ?? 0}</span> 杯
              </div>
            </div>
            <div className="set-row-ctl focus-reminder-ctl">
              <button type="button" className="focus-btn ghost" data-water-drink onClick={drink} disabled={!water}>
                喝了一杯
              </button>
              <IntervalPicker
                value={water?.intervalMin ?? 60}
                label="喝水提醒间隔"
                nextData="water"
                prevData="water"
                onChange={(m) => water && setWater(water.enabled, m)}
              />
              <button
                type="button"
                role="switch"
                aria-checked={water?.enabled === true}
                aria-label="喝水提醒"
                data-water-switch
                className={`set-switch ${water?.enabled ? 'on' : ''}`}
                disabled={!water}
                onClick={() => water && setWater(!water.enabled, water.intervalMin)}
              >
                <span className="set-knob" />
              </button>
              <button
                type="button"
                className="focus-remove"
                aria-label="移除喝水"
                title="移除喝水"
                data-water-remove
                onClick={() => setWaterPresent(false)}
              >
                ×
              </button>
            </div>
          </div>
        ) : null}

        {reminders.map((r) => {
          const doneToday = r.kind === 'remind' && r.doneDay === localDayKey(new Date(now))
          return (
            <div
              className="set-row"
              key={r.id}
              data-reminder-id={r.id}
              data-reminder-kind={r.kind}
            >
              <div className="set-row-text">
                <div className="set-label">
                  {r.name}
                  <span className="focus-kind-tag">{r.kind === 'record' ? '记录型' : '提醒型'}</span>
                </div>
                <div className="set-hint" data-reminder-hint>
                  {doneFlashId === r.id
                    ? r.kind === 'record'
                      ? '已记一次，重新计时'
                      : '今天已完成'
                    : reminderHint(r, now)}
                </div>
              </div>
              <div className="set-row-ctl focus-reminder-ctl">
                <button
                  type="button"
                  className="focus-btn ghost"
                  data-reminder-done
                  disabled={doneToday}
                  onClick={() => doneReminder(r)}
                >
                  已完成
                </button>
                <IntervalPicker
                  value={r.intervalMin}
                  label={`${r.name}提醒间隔`}
                  nextData="reminder"
                  onChange={(m) => updateReminder(r, { intervalMin: m })}
                />
                <button
                  type="button"
                  role="switch"
                  aria-checked={r.enabled}
                  aria-label={`${r.name}提醒`}
                  data-reminder-switch
                  className={`set-switch ${r.enabled ? 'on' : ''}`}
                  onClick={() => updateReminder(r, { enabled: !r.enabled })}
                >
                  <span className="set-knob" />
                </button>
                <button
                  type="button"
                  className="focus-remove"
                  aria-label={`移除${r.name}`}
                  title={`移除${r.name}`}
                  data-reminder-remove
                  onClick={() => removeReminder(r)}
                >
                  ×
                </button>
              </div>
            </div>
          )
        })}

        {showAdd ? (
          <div className="focus-add">
            {addPresets.map((name) => (
              <button
                key={name}
                type="button"
                className="focus-chip"
                data-reminder-preset={name}
                disabled={name !== '喝水' && reminderNames.has(name)}
                onClick={() => addReminder(name)}
              >
                ＋ {name}
              </button>
            ))}
            {!atCap ? (
              <>
                <div className="focus-kind" role="group" aria-label="新提醒类型">
                  <button
                    type="button"
                    className={`focus-btn ${draftKind === 'remind' ? 'on' : ''}`}
                    data-kind-option="remind"
                    title="到点提醒，点「已完成」后当天不再弹，明天恢复"
                    onClick={() => setDraftKind('remind')}
                  >
                    提醒型
                  </button>
                  <button
                    type="button"
                    className={`focus-btn ${draftKind === 'record' ? 'on' : ''}`}
                    data-kind-option="record"
                    title="到点提醒，点「已完成」记一次数并继续提醒"
                    onClick={() => setDraftKind('record')}
                  >
                    记录型
                  </button>
                </div>
                <input
                  className="focus-input"
                  value={draftName}
                  maxLength={20}
                  placeholder="自定义名称，例如 吃药"
                  data-reminder-name
                  onChange={(e) => setDraftName(e.target.value)}
                />
                <button
                  type="button"
                  className="focus-btn"
                  data-reminder-add
                  disabled={!canAddDraft}
                  onClick={() => {
                    addReminder(draft, draftKind)
                    setDraftName('')
                  }}
                >
                  添加
                </button>
                {draft.length > 0 && draftTaken ? (
                  <span className="focus-add-hint">已有同名提醒</span>
                ) : null}
              </>
            ) : (
              <span className="focus-add-hint">
                最多 {MAX_REMINDERS} 条；要换内容先移除一条。
              </span>
            )}
          </div>
        ) : (
          <div className="pet-set-tip">最多 {MAX_REMINDERS} 条；要换内容先移除一条。</div>
        )}
      </div>
    </div>
  )
}
