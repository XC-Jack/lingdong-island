import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { FocusDuration, FocusReminder, FocusState, WaterInterval } from '../../../shared/types'
import { FOCUS_DURATIONS, MAX_REMINDERS, WATER_INTERVALS } from '../../../shared/types'

/**
 * 设置窗口「专注·喝水」分区（SPEC-focus-water）。
 *
 * 计时与喝水提醒的真相都在主进程 `focusStore.ts`：这里只负责发命令和画状态。
 * 主进程每秒推一次 `focus:changed`，所以倒计时能走秒；暂停时推的是冻结的剩余时间。
 * 不放在岛里是用户 2026-12-13 的选择：入口与状态在设置页 + 托盘菜单，岛布局不动。
 */

function fmt(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

export default function FocusSection(): ReactElement {
  const [state, setState] = useState<FocusState | null>(null)
  const [draftName, setDraftName] = useState('')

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

  const addReminder = (name: string): void => {
    window.island
      .focusReminderAdd(name, 60)
      .then(setState)
      .catch(() => {})
  }
  const updateReminder = (r: FocusReminder, patch: { enabled?: boolean; intervalMin?: WaterInterval }): void => {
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
  }

  const session = state?.session ?? null
  const running = session !== null && session.endsAt !== null
  const paused = session !== null && session.endsAt === null
  const water = state?.water ?? null
  const reminders = state?.reminders ?? []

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
              {paused ? '已暂停，继续后接着走。' : `正在专注 ${session.durationMin} 分钟，结束会弹系统通知。`}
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
          结束只弹一条「专注结束」通知，不会自动开始下一轮；中途关掉应用再打开，未结束的会话会接着计时。
        </div>
      </div>

      {/* ---------- 喝水 ---------- */}
      <div className="set-card focus-card">
        <div className="pet-set-head">喝水</div>
        <div className="set-row">
          <div className="set-row-text">
            <div className="set-label">喝水提醒</div>
            <div className="set-hint">默认关闭；打开后按间隔提醒，只在 08:00–22:00 弹。</div>
          </div>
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
        </div>
        <div className="set-row">
          <div className="set-row-text">
            <div className="set-label">提醒间隔</div>
            <div className="set-hint">从上一次提醒或「喝了一杯」开始计时，不叠加。</div>
          </div>
          <div className="focus-opts" role="radiogroup" aria-label="喝水提醒间隔">
            {WATER_INTERVALS.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={water?.intervalMin === m}
                data-water-interval={m}
                className={`focus-opt ${water?.intervalMin === m ? 'on' : ''}`}
                disabled={!water}
                onClick={() => water && setWater(water.enabled, m)}
              >
                {m} 分钟
              </button>
            ))}
          </div>
        </div>
        <div className="set-row">
          <div className="set-row-text">
            <div className="set-label">
              今天已喝 <span data-water-cups>{water?.cups ?? 0}</span> 杯
            </div>
            <div className="set-hint">跨天自动归零；点一下记一杯，并把下次提醒重新计时。</div>
          </div>
          <button type="button" className="focus-btn" data-water-drink onClick={drink} disabled={!water}>
            喝了一杯
          </button>
        </div>
      </div>

      {/* ---------- 其它提醒（SPEC-habit-reminders） ---------- */}
      <div className="set-card focus-card">
        <div className="pet-set-head">其它提醒</div>
        <div className="set-hint">
          最多 {MAX_REMINDERS} 条；只在 08:00–22:00 提醒，点通知等于「已完成」并重新计时。
        </div>
        {reminders.map((r) => (
          <div className="focus-reminder" key={r.id} data-reminder-id={r.id}>
            <div className="set-row">
              <div className="set-row-text">
                <div className="set-label">{r.name}</div>
                <div className="set-hint">{r.enabled ? `每 ${r.intervalMin} 分钟提醒` : '已关闭'}</div>
              </div>
              <div className="set-row-ctl focus-reminder-ctl">
                <button
                  type="button"
                  className="focus-btn ghost"
                  data-reminder-done
                  onClick={() => doneReminder(r)}
                >
                  已完成
                </button>
                <select
                  className="focus-select"
                  value={r.intervalMin}
                  aria-label={`${r.name}提醒间隔`}
                  data-reminder-interval
                  onChange={(e) =>
                    updateReminder(r, { intervalMin: Number(e.target.value) as WaterInterval })
                  }
                >
                  {WATER_INTERVALS.map((m) => (
                    <option key={m} value={m}>
                      {m} 分钟
                    </option>
                  ))}
                </select>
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
                  className="focus-btn ghost"
                  data-reminder-remove
                  onClick={() => removeReminder(r)}
                >
                  移除
                </button>
              </div>
            </div>
          </div>
        ))}
        {reminders.length < MAX_REMINDERS ? (
          <>
            <div className="set-row">
              <div className="set-row-text">
                <div className="set-label">添加提醒</div>
                <div className="set-hint">预设直接添加；新提醒默认开启、每 60 分钟，可再改间隔。</div>
              </div>
              <div className="set-row-ctl focus-reminder-ctl">
                <button
                  type="button"
                  className="focus-btn"
                  data-reminder-preset="起身活动"
                  onClick={() => addReminder('起身活动')}
                >
                  起身活动
                </button>
                <button
                  type="button"
                  className="focus-btn"
                  data-reminder-preset="护眼休息"
                  onClick={() => addReminder('护眼休息')}
                >
                  护眼休息
                </button>
              </div>
            </div>
            <div className="set-row">
              <div className="set-row-text">
                <input
                  className="focus-input"
                  value={draftName}
                  maxLength={20}
                  placeholder="自定义名称，例如 吃药"
                  data-reminder-name
                  onChange={(e) => setDraftName(e.target.value)}
                />
              </div>
              <div className="set-row-ctl">
                <button
                  type="button"
                  className="focus-btn"
                  data-reminder-add
                  disabled={!draftName.trim()}
                  onClick={() => {
                    addReminder(draftName)
                    setDraftName('')
                  }}
                >
                  添加
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="pet-set-tip">最多 {MAX_REMINDERS} 条；要换内容先移除一条。</div>
        )}
      </div>
    </div>
  )
}
