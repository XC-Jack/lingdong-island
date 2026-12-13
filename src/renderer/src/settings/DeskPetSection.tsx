import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { PetMode, PetOutMode, PetSkinId } from '../../../shared/types'
import { PET_OUT_MODES } from '../../../shared/types'
import Pet from '../pet/Pet'
import { listPetSkins } from '../pet'

/**
 * 设置窗口「桌宠」分区（SPEC-deskpet-skin / SPEC-deskpet-out / SPEC-deskpet-walk / SPEC-pet-out-mode）。
 *
 * - 皮肤：三套可切换，选中立刻生效（岛、宠物窗口和这里共用 prefs.petSkin）。
 * - 出岛方式：只在两个方式里选（独立小窗口 / 自由走动），写 `petOutMode`，
 *   **不会立刻把宠物放出去**；什么时候出岛由托盘 / 右键的「让桌宠出岛」决定。
 *   用户 2026-11-29 明确要求这样拆开（SPEC-pet-out-mode）。
 *
 * 为什么皮肤不给「保存」按钮：桌宠在另外两个窗口实时渲染，用户改完就想立刻看到效果。
 * 出岛方式则相反——它只是「下次出去用哪种方式」，立刻出门反而是打扰。
 */

/** 出岛方式的两档文案：label 给按钮，desc 解释它是什么意思 */
const MODE_META: Record<PetOutMode, { label: string; desc: string }> = {
  window: {
    label: '独立小窗口',
    desc: '单独浮在桌面上的一只，拖到哪都行，关掉重开会回到原位。右键可以收回岛里。',
  },
  free: {
    label: '自由走动',
    desc: '自己在桌面上随机溜达：先贴一次边，之后每次随机换个地方（屏幕中间或靠边）斜着走过去，停多久、走多快都不固定，路线不重复；拖它、点它、右键都照旧。'
  }
}

export default function DeskPetSection(): ReactElement {
  const [skin, setSkin] = useState<PetSkinId>('capsule')
  const [outMode, setOutMode] = useState<PetOutMode>('window')
  /** 宠物当前在哪（只读展示：在岛里 / 岛外·独立窗口 / 岛外·自由走动） */
  const [current, setCurrent] = useState<PetMode>('island')
  // 用户点过就不再接受启动回填（与页面管理分区同一个防覆盖思路）
  const dirty = useRef(false)

  useEffect(() => {
    let alive = true
    window.island
      .prefsGet()
      .then((p) => {
        if (!alive || dirty.current) return
        if (p.petSkin) setSkin(p.petSkin)
        if (p.petOutMode) setOutMode(p.petOutMode)
        if (p.petMode) setCurrent(p.petMode)
      })
      .catch(() => {
        /* 读不到就用默认 */
      })
    // 岛里（或另一处）改了偏好也要跟上
    const off = window.island.onPrefsChanged((p) => {
      if (p.petSkin) setSkin(p.petSkin)
      if (p.petOutMode) setOutMode(p.petOutMode)
      if (p.petMode) setCurrent(p.petMode)
      // prefs 里没有 petMode = 已经回到岛里（island）
      else setCurrent('island')
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const pickSkin = (id: PetSkinId): void => {
    dirty.current = true
    setSkin(id)
    window.island.prefsSet({ petSkin: id }).catch(() => {
      /* 写失败下次还是旧值，不打扰用户 */
    })
  }

  const pickOutMode = (m: PetOutMode): void => {
    dirty.current = true
    setOutMode(m)
    window.island.prefsSet({ petOutMode: m }).catch(() => {
      /* 同上 */
    })
  }

  const currentText =
    current === 'island'
      ? '在岛里'
      : current === 'free'
        ? '岛外 · 自由走动'
        : '岛外 · 独立小窗口'

  const skins = listPetSkins()

  return (
    <div className="pet-set">
      {/* ---------- 预览：大尺寸画法，会呼吸会眨眼 ---------- */}
      <div className="pet-set-preview" data-skin={skin}>
        <Pet skin={skin} mood="idle" size="full" />
        <div className="pet-set-preview-name">{skins.find((s) => s.id === skin)?.name ?? '—'}</div>
      </div>

      {/* ---------- 皮肤 ---------- */}
      <div className="set-card pet-set-card">
        <div className="pet-set-head">形象</div>
        {skins.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`pet-set-skin ${skin === s.id ? 'on' : ''}`}
            data-skin-id={s.id}
            aria-pressed={skin === s.id}
            onClick={() => pickSkin(s.id as PetSkinId)}
          >
            <span className="pet-set-skin-thumb">
              <Pet skin={s.id} mood="idle" size="full" />
            </span>
            <span className="pet-set-skin-text">
              <span className="pet-set-skin-name">{s.name}</span>
              <span className="pet-set-skin-desc">{s.desc}</span>
            </span>
            <span className="pet-set-radio" aria-hidden="true" />
          </button>
        ))}
        <div className="pet-set-tip">
          想自己画一只？以后这里会支持「导入皮肤包」——一个文件夹放几张图就能换，不用改代码。
        </div>
      </div>

      {/* ---------- 出岛方式 ---------- */}
      <div className="set-card pet-set-card">
        <div className="pet-set-head">出岛方式</div>
        <div className="pet-set-tip" data-pet-current={current}>
          当前：<strong>{currentText}</strong>
          {current === 'island'
            ? '。从托盘或岛内右键点「让桌宠出岛」时，按下面选的方式出来。'
            : '。从托盘或岛内右键点「让桌宠回到岛里」可以收回。'}
        </div>
        {PET_OUT_MODES.map((m) => {
          const meta = MODE_META[m]
          return (
            <button
              key={m}
              type="button"
              className={`pet-set-mode ${outMode === m ? 'on' : ''}`}
              data-mode={m}
              aria-pressed={outMode === m}
              onClick={() => pickOutMode(m)}
            >
              <span className="pet-set-mode-text">
                <span className="pet-set-mode-name">{meta.label}</span>
                <span className="pet-set-mode-desc">{meta.desc}</span>
              </span>
              <span className="pet-set-radio" aria-hidden="true" />
            </button>
          )
        })}
        <div className="pet-set-tip">
          这里只决定「出岛时用哪种方式」，选完不会立刻出去。两种方式下在它身上点右键都能收回岛里；
          宠物已经在外面时切换，下次回岛再出岛才生效。
        </div>
      </div>
    </div>
  )
}
