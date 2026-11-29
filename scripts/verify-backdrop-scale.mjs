/**
 * 底图采样坐标换算的纯数学校验（不需要起 Electron）。
 *
 * 背景：持续抓屏流把「岛窗口两侧各 1 列屏幕像素」插值成底图。窗口坐标来自
 * window.screenX / outerWidth（DIP），底图视频来自桌面捕获（物理像素），
 * displayBounds 也是 DIP。换算必须用「视频 px / DIP」= videoWidth / displayBounds.width。
 * 2026-11-29 在 150% 缩放下实测发现旧公式多除了一次 scaleFactor：采样列落到岛左侧
 * 数百像素处（黑带对照：旧 71 灰 vs 新 255 白）。
 *
 * 本脚本直接从 App.tsx 抽取绘制的坐标换算源码执行，避免测试与实现各写一份。
 * 覆盖：100% / 150%（视频物理像素 / DIP 尺寸两种）/ 副屏负坐标 / 贴边钳制。
 */
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
const m = src.match(/const dipW = meta\.displayBounds\.width \|\| 1[\s\S]*?const hY = clamp\(Math\.round\(winH\), 1, vh - topY\)/)
if (!m) {
  console.error('❌ 未在 App.tsx 找到底图坐标换算源码（函数被改名/挪走了？）')
  process.exit(1)
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const geom = new Function('window', 'meta', 'video', 'clamp', m[0] + '; return { leftX, rightX, topY, hY }')
const run = (win, meta, video) => geom(win, meta, video, clamp)

const cases = []
const add = (name, win, meta, video, expect) => cases.push({ name, win, meta, video, expect })

add('100% 1920×1080，窗口 x=833 y=6 255×290',
  { screenX: 833, screenY: 6, outerWidth: 255, outerHeight: 290 },
  { displayBounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
  { videoWidth: 1920, videoHeight: 1080 },
  { leftX: 831, rightX: 1089, topY: 6, hY: 290 })

add('150% 缩放，视频给物理像素 2880×1620',
  { screenX: 833, screenY: 6, outerWidth: 255, outerHeight: 290 },
  { displayBounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5 },
  { videoWidth: 2880, videoHeight: 1620 },
  { leftX: 1248, rightX: 1633, topY: 9, hY: 435 })

add('150% 缩放，视频只给 DIP 尺寸 1920×1080',
  { screenX: 833, screenY: 6, outerWidth: 255, outerHeight: 290 },
  { displayBounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5 },
  { videoWidth: 1920, videoHeight: 1080 },
  { leftX: 831, rightX: 1089, topY: 6, hY: 290 })

add('副屏在主屏左侧（负坐标）',
  { screenX: -1900, screenY: 10, outerWidth: 300, outerHeight: 200 },
  { displayBounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
  { videoWidth: 1920, videoHeight: 1080 },
  { leftX: 18, rightX: 321, topY: 10, hY: 200 })

add('副屏在主屏上方（负 y）',
  { screenX: 100, screenY: -1000, outerWidth: 200, outerHeight: 150 },
  { displayBounds: { x: 0, y: -1080, width: 1920, height: 1080 }, scaleFactor: 1 },
  { videoWidth: 1920, videoHeight: 1080 },
  { leftX: 98, rightX: 301, topY: 80, hY: 150 })

add('窗口贴右边缘：rightX 钳到 vw-1',
  { screenX: 1700, screenY: 0, outerWidth: 300, outerHeight: 100 },
  { displayBounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
  { videoWidth: 1920, videoHeight: 1080 },
  { leftX: 1698, rightX: 1919, topY: 0, hY: 100 })

add('窗口贴下边缘：hY 钳制不越界',
  { screenX: 10, screenY: 1000, outerWidth: 100, outerHeight: 200 },
  { displayBounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
  { videoWidth: 1920, videoHeight: 1080 },
  { leftX: 8, rightX: 111, topY: 1000, hY: 80 })

let pass = 0
for (const c of cases) {
  const r = run(c.win, c.meta, c.video)
  const ok = Object.entries(c.expect).every(([k, v]) => r[k] === v)
  const inBounds = r.leftX >= 0 && r.rightX >= 0 && r.rightX <= c.video.videoWidth - 1 && r.topY + r.hY <= c.video.videoHeight
  if (ok && inBounds) {
    pass++
    console.log('  ✓ ' + c.name)
  } else {
    console.log('  ✗ ' + c.name)
    console.log('    got=' + JSON.stringify(r) + ' expect=' + JSON.stringify(c.expect) + ' inBounds=' + inBounds)
  }
}
console.log(`\n${pass} / ${cases.length} 通过`)
if (pass !== cases.length) process.exit(1)
