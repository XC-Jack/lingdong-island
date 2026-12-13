// verify-schedule-remind.mjs：SPEC-schedule-repeat-remind 的提醒判定离线验证（不需要起 Electron）。
//
// 直接从 src/main/scheduleStore.ts 抽取 remindDecision() 源码执行，避免测试与实现各写一份。
// 覆盖：首次 / 未到点 / 已完成 / 非今天 / 无时间 / 间隔未到 / 间隔已到 /
//       不重复档 / 旧数据只有 reminded=true 的回落 / 旧数据已超间隔。
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/main/scheduleStore.ts', import.meta.url), 'utf8')
const m = src.match(/export function remindDecision\([\s\S]*?\n\}/)
if (!m) {
  console.error('❌ 未在 scheduleStore.ts 找到 remindDecision()（函数被改名/挪走了？）')
  process.exit(1)
}
const js = m[0]
  .replace('export ', '')
  .replace(
    /function remindDecision\([\s\S]*?\): RemindDecision \{/,
    'function remindDecision(it, hm, today, nowMs, everyMinutes) {'
  )
const remindDecision = new Function(`${js}; return remindDecision`)()

const TODAY = '2026-11-30'
const YESTERDAY = '2026-11-29'
const at = (hm, day = TODAY) => {
  const [h, mi] = hm.split(':').map(Number)
  const [y, mo, d] = day.split('-').map(Number)
  return new Date(y, mo - 1, d, h, mi, 0, 0).getTime()
}
const base = (over = {}) => ({
  id: 'x',
  text: 't',
  day: TODAY,
  time: '10:00',
  done: false,
  reminded: false,
  lastRemindedAt: null,
  createdAt: 0,
  ...over
})

let failures = 0
const cases = []
const add = (name, item, hm, every, expect, now = at(hm)) =>
  cases.push({ name, item: base(item), hm, now, every, expect })

// —— 基本判定 ——
add('到点未提醒 → first', {}, '10:00', 10, 'first')
add('还没到点 → none', {}, '09:59', 10, 'none')
add('已完成 → none', { done: true }, '10:00', 10, 'none')
add('不是今天 → none', { day: YESTERDAY }, '10:00', 10, 'none')
add('没有时间 → none', { time: null }, '10:00', 10, 'none')

// —— 补提醒间隔 ——
add(
  '上次提醒 9 分钟前（间隔 10）→ none',
  { reminded: true, lastRemindedAt: at('10:00') },
  '10:09',
  10,
  'none',
  at('10:09')
)
add(
  '上次提醒 10 分钟前（间隔 10）→ repeat',
  { reminded: true, lastRemindedAt: at('10:00') },
  '10:10',
  10,
  'repeat',
  at('10:10')
)
add(
  '上次提醒 30 分钟前（间隔 10）→ repeat',
  { reminded: true, lastRemindedAt: at('10:00') },
  '10:30',
  10,
  'repeat',
  at('10:30')
)
add(
  '间隔 0（不重复），上次提醒很久 → none',
  { reminded: true, lastRemindedAt: at('08:00') },
  '10:30',
  0,
  'none',
  at('10:30')
)

// —— 旧数据回落：只有 reminded=true，没有 lastRemindedAt ——
add(
  '旧数据：到点才 5 分钟（间隔 10）→ none',
  { reminded: true },
  '10:05',
  10,
  'none',
  at('10:05')
)
add(
  '旧数据：到点已 12 分钟（间隔 10）→ repeat',
  { reminded: true },
  '10:12',
  10,
  'repeat',
  at('10:12')
)
add(
  '旧数据 + 不重复档 → none',
  { reminded: true },
  '11:00',
  0,
  'none',
  at('11:00')
)

for (const c of cases) {
  const got = remindDecision(c.item, c.hm, TODAY, c.now, c.every)
  if (got === c.expect) continue
  failures++
  console.error(`FAIL: ${c.name}（期望 ${c.expect}，实际 ${got}）`)
}

if (failures === 0) {
  console.log(`remindDecision 判定 ${cases.length}/${cases.length} 通过`)
  process.exit(0)
}
console.error(`${failures} 项失败`)
process.exit(1)
