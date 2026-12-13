/**
 * 底图左右采样列的像素索引回归测试（不需要起 Electron）。
 *
 * 背景：绘制循环把岛左右各一列画进一块 2 宽 × 128 高的中间画布
 * （左列 x=0、右列 x=1），再用 getImageData 读回来做横向插值。
 * 2 宽画布每行 8 字节：左列 y*8，右列 y*8+4。
 * 2026-11-29 独立验收发现旧代码写成 y*4 / (y+H)*4（那是 1 宽 × 256 高的步长），
 * 纯色背景下看不出来，有纵向渐变时底图颜色就错了。
 *
 * 本脚本直接从 App.tsx 抽取这段循环源码执行，用合成像素验证：
 *  - 横向对比（左列 vs 右列颜色不同）：每一行 x=0 必须是左色，x=127 必须是右色；
 *  - 纵向变化（左右同色但逐行变化）：每一行输出必须等于该行的颜色。
 */
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
const m = src.match(/const px = cctx\.getImageData\(0, 0, 2, H\)\.data[\s\S]*?ctx\.putImageData\(img, 0, 0\)/)
if (!m) {
  console.error('❌ 未在 App.tsx 找到采样像素读取/插值源码（被改名/挪走了？）')
  process.exit(1)
}
const run = new Function('cctx', 'img', 'ctx', 'W', 'H', m[0])

const W = 128
const H = 128
const buildPx = (leftAt, rightAt) => {
  const px = new Uint8ClampedArray(2 * H * 4)
  for (let y = 0; y < H; y++) {
    const l = leftAt(y)
    const r = rightAt(y)
    const li = y * 8
    px[li] = l[0]; px[li + 1] = l[1]; px[li + 2] = l[2]; px[li + 3] = 255
    px[li + 4] = r[0]; px[li + 5] = r[1]; px[li + 6] = r[2]; px[li + 7] = 255
  }
  return px
}
const render = (leftAt, rightAt) => {
  const img = { data: new Uint8ClampedArray(W * H * 4) }
  const cctx = { getImageData: () => ({ data: buildPx(leftAt, rightAt) }) }
  run(cctx, img, { putImageData() {} }, W, H)
  const out = (x, y) => {
    const o = (y * W + x) * 4
    return [img.data[o], img.data[o + 1], img.data[o + 2]]
  }
  return { out, data: img.data }
}
const eq = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]

let fail = 0
const check = (name, cond, detail) => {
  if (cond) console.log('  ✓ ' + name)
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')) }
}

// 1. 横向对比：左列恒 [10,20,30]，右列恒 [200,210,220]
{
  const { out } = render(() => [10, 20, 30], () => [200, 210, 220])
  let badL = 0, badR = 0
  for (let y = 0; y < H; y++) {
    if (!eq(out(0, y), [10, 20, 30])) badL++
    if (!eq(out(W - 1, y), [200, 210, 220])) badR++
  }
  check('横向对比：每行最左 = 左列颜色', badL === 0, `${badL} 行不符（例 y=1 → ${JSON.stringify(out(0, 1))}）`)
  check('横向对比：每行最右 = 右列颜色', badR === 0, `${badR} 行不符（例 y=1 → ${JSON.stringify(out(W - 1, 1))}）`)
  check('横向单调：中间介于两色之间', (() => {
    const c = out(64, 0)
    return c[0] > 10 && c[0] < 200 && c[1] > 20 && c[1] < 210
  })())
  check('alpha 全 255', (() => {
    const d = render(() => [1, 2, 3], () => [4, 5, 6]).data
    for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return false
    return true
  })())
}

// 2. 纵向变化：左右同色，每行颜色 = [y, (y*2)%256, 100]
{
  const rowCol = (y) => [y, (y * 2) % 256, 100]
  const { out } = render(rowCol, rowCol)
  let bad = 0, first = ''
  for (let y = 0; y < H; y++) {
    if (!eq(out(0, y), rowCol(y)) || !eq(out(64, y), rowCol(y)) || !eq(out(W - 1, y), rowCol(y))) {
      bad++
      if (!first) first = `y=${y} 期望 ${JSON.stringify(rowCol(y))} 实际 ${JSON.stringify(out(0, y))}`
    }
  }
  check('纵向变化：每行输出 = 该行采样色', bad === 0, `${bad} 行不符；${first}`)
}

console.log(`\n${fail === 0 ? '全部通过' : fail + ' 项失败'}`)
if (fail !== 0) process.exit(1)
