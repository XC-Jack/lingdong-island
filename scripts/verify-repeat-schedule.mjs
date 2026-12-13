// verify-repeat-schedule.mjs：SPEC-repeat-schedule 的日期推算离线验证（不需要起 Electron）。
//
// 直接从 src/main/scheduleStore.ts 抽取 dayKey() / nextRepeatDay() 源码执行，
// 避免测试与实现各写一份。
// 覆盖：每天跨月/跨年、每周、每月 1 月 31 日 → 2 月 28/29 日 → 3 月 31 日、12 月跨年、锚点缺失。
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/main/scheduleStore.ts', import.meta.url), 'utf8')
const dayKeyMatch = src.match(/function dayKey\([\s\S]*?\n\}/)
const nextMatch = src.match(/export function nextRepeatDay\([\s\S]*?\n\}/)
if (!dayKeyMatch || !nextMatch) {
  console.error('❌ 未在 scheduleStore.ts 找到 dayKey() / nextRepeatDay()（函数被改名/挪走了？）')
  process.exit(1)
}
const dayKeyJs = dayKeyMatch[0].replace(
  /function dayKey\([\s\S]*?\): string \{/,
  'function dayKey(d = new Date()) {'
)
const nextJs = nextMatch[0]
  .replace('export ', '')
  .replace(
    /function nextRepeatDay\([\s\S]*?\): string \{/,
    'function nextRepeatDay(day, repeat, repeatDay) {'
  )
const nextRepeatDay = new Function(`${dayKeyJs}; ${nextJs}; return nextRepeatDay`)()

const cases = [
  ['每天：月末跨月', '2026-11-30', 'daily', null, '2026-12-01'],
  ['每天：年末跨年', '2026-12-31', 'daily', null, '2027-01-01'],
  ['每周：同日 +7 天', '2026-11-30', 'weekly', null, '2026-12-07'],
  ['每周：跨年', '2026-12-28', 'weekly', null, '2027-01-04'],
  ['每月：普通月份', '2026-01-15', 'monthly', 15, '2026-02-15'],
  ['每月：1/31 → 2/28（平年）', '2026-01-31', 'monthly', 31, '2026-02-28'],
  ['每月：1/31 → 2/29（闰年）', '2024-01-31', 'monthly', 31, '2024-02-29'],
  ['每月：2/28 之后回到 3/31（锚点 31）', '2026-02-28', 'monthly', 31, '2026-03-31'],
  ['每月：锚点缺失时取当天几号', '2026-03-31', 'monthly', null, '2026-04-30'],
  ['每月：12 月跨年', '2026-12-15', 'monthly', 15, '2027-01-15']
]

let failures = 0
for (const [name, day, repeat, anchor, expect] of cases) {
  const got = nextRepeatDay(day, repeat, anchor)
  const ok = got === expect
  if (!ok) failures += 1
  console.log(`${ok ? '✅' : '❌'} ${name}：${day} → ${got}${ok ? '' : `（期望 ${expect}）`}`)
}

if (failures > 0) {
  console.error(`\n❌ nextRepeatDay 判定 ${cases.length - failures}/${cases.length} 通过`)
  process.exit(1)
}
console.log(`\n✅ nextRepeatDay 判定 ${cases.length}/${cases.length} 通过`)
