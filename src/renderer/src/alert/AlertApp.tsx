import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { FocusAlert } from '../../../shared/types'

/**
 * 闹钟式提醒小窗（SPEC-focus-alarm-alert，2026-12-19）。
 *
 * 真相在主进程 focusStore 的 alerts 队列：这里只画状态、转发「已完成 / 知道了」。
 * 队列非空时循环播放提示音（Web Audio 实时合成，不依赖音频文件）；
 * 主进程通过 `focus:changed` 把最新队列推过来，点掉最后一条后自动停止发声、主进程隐藏窗口。
 */

function BellIcon(): ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path
        d="M12 3a6 6 0 0 0-6 6v3.6c0 .8-.3 1.6-.9 2.2l-.8.8c-.5.5-.1 1.4.6 1.4h14.2c.7 0 1.1-.9.6-1.4l-.8-.8c-.6-.6-.9-1.4-.9-2.2V9a6 6 0 0 0-6-6Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M9.7 19.2a2.4 2.4 0 0 0 4.6 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** 循环响铃：三声一组（低-低-高），每组间隔约 1.5 秒，直到 active 变 false */
function useRingingSound(active: boolean): void {
  useEffect(() => {
    if (!active || !window.island.focusSoundEnabled) return
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return
    let ctx: AudioContext
    try {
      ctx = new Ctor()
    } catch {
      return
    }
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const beep = (freq: number, at: number, dur: number): void => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'triangle'
      osc.frequency.value = freq
      // 包络：快速起音 + 指数衰减，避免爆音
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(0.3, at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(at)
      osc.stop(at + dur + 0.03)
    }

    const ringOnce = (): void => {
      if (stopped || ctx.state === 'closed') return
      const t = ctx.currentTime + 0.04
      beep(880, t, 0.16)
      beep(880, t + 0.24, 0.16)
      beep(1174.66, t + 0.48, 0.24)
      timer = setTimeout(ringOnce, 1500)
    }

    void ctx.resume().catch(() => {})
    ringOnce()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      void ctx.close().catch(() => {})
    }
  }, [active])
}

export default function AlertApp(): ReactElement {
  const [alerts, setAlerts] = useState<FocusAlert[]>([])

  useEffect(() => {
    let alive = true
    window.island
      .focusGetState()
      .then((s) => {
        if (alive) setAlerts(s.alerts)
      })
      .catch(() => {})
    const off = window.island.onFocusChanged((s) => setAlerts(s.alerts))
    return () => {
      alive = false
      off()
    }
  }, [])

  useRingingSound(alerts.length > 0)

  const ack = (id: string): void => {
    window.island
      .focusAlertAck(id)
      .then((s) => setAlerts(s.alerts))
      .catch(() => {})
  }

  const restart = (id: string): void => {
    window.island
      .focusAlertRestart(id)
      .then((s) => setAlerts(s.alerts))
      .catch(() => {})
  }

  return (
    <div className="alert-shell" data-alert-window>
      <div className="alert-card">
        <div className="alert-head">
          <span className="alert-bell">
            <BellIcon />
          </span>
          <span className="alert-brand">灵动岛提醒</span>
          <span className="alert-count">
            {alerts.length > 1 ? `${alerts.length} 条待处理` : '点一下按钮停止响铃'}
          </span>
        </div>
        <div className="alert-list">
          {alerts.map((a) => (
            <div className="alert-item" key={a.id} data-alert-id={a.id} data-alert-kind={a.kind}>
              <div className="alert-text">
                <div className="alert-title">{a.title}</div>
                <div className="alert-body">{a.body}</div>
              </div>
              <div className="alert-actions">
                <button
                  type="button"
                  className="alert-restart"
                  data-alert-restart
                  onClick={() => restart(a.id)}
                >
                  重新计时
                </button>
                <button type="button" className="alert-ack" data-alert-ack onClick={() => ack(a.id)}>
                  {a.actionLabel}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
