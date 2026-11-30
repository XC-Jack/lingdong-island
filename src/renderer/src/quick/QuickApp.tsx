import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * 全局快速记一条（SPEC-quick-capture）。
 *
 * 一个输入框 + 一行提示：回车存为今天的日程（无时间），Esc 或失焦收起。
 * 主进程每次呼出都会发 `quick:reset`，这里清空输入并聚焦。
 */
export default function QuickApp(): React.JSX.Element {
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const reset = useCallback(() => {
    setText('')
    setSaving(false)
    // 等一帧，确保窗口 show 之后焦点能落到输入框
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [])

  useEffect(() => {
    const off = window.island.onQuickCaptureReset(reset)
    inputRef.current?.focus()
    return off
  }, [reset])

  const save = useCallback(async () => {
    const t = text.trim()
    if (!t || saving) return
    setSaving(true)
    const ok = await window.island.quickCaptureSave(t)
    if (!ok) {
      // 主进程拒绝（空串）时保持窗口开着，让用户继续输入
      setSaving(false)
      inputRef.current?.focus()
    }
  }, [text, saving])

  return (
    <div className="quick-shell">
      <input
        ref={inputRef}
        className="quick-input"
        value={text}
        placeholder="记一条今天的日程，回车保存"
        aria-label="快速记一条"
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void save()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            window.island.quickCaptureHide()
          }
        }}
      />
      <div className="quick-hint">回车存为今天的日程 · Esc 取消</div>
    </div>
  )
}
