// verify-notify-filter.mjs：通知列表可见性判定离线验证（不需要起 Electron）。
//
// 直接从 src/main/notifyStore.ts 抽取 filterNotifyItems() 源码执行，避免测试与实现各写一份。
// 2026-11-30 按预览反馈把「按应用免打扰」改成全局开关后，这里只剩清空水位判定；
// 全局开关由 e2e-notify-filter.mjs 走真实 IPC 验证。
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/main/notifyStore.ts', import.meta.url), 'utf8')
const m = src.match(/export function filterNotifyItems\([\s\S]*?\n\}/)
if (!m) {
  console.error('❌ 未在 notifyStore.ts 找到 filterNotifyItems()（函数被改名/挪走了？）')
  process.exit(1)
}
const js = m[0]
  .replace('export ', '')
  .replace(
    /function filterNotifyItems\([\s\S]*?\): NotifyItem\[\] \{/,
    'function filterNotifyItems(list, hiddenUntil) {'
  )
const filterNotifyItems = new Function(`${js}; return filterNotifyItems`)()

const item = (id, order) => ({ id, order, app: 'QQ', appLabel: 'QQ', icon: null, title: 't', body: '', arrival: 0, launch: null })
const list = [item(1, 1), item(2, 2), item(3, 3), item(4, 4), item(5, 5), item(6, 6)]

let failures = 0
const check = (name, hidden, expectIds, items = list) => {
  const got = filterNotifyItems(items, hidden).map((i) => i.id)
  const ok = JSON.stringify(got) === JSON.stringify(expectIds)
  if (!ok) failures += 1
  console.log(`${ok ? '✅' : '❌'} ${name}：${JSON.stringify(got)}${ok ? '' : `（期望 ${JSON.stringify(expectIds)}）`}`)
}

check('不设水位 → 全部', 0, [1, 2, 3, 4, 5, 6])
check('清空水位 3 → 只留 order>3', 3, [4, 5, 6])
check('水位等于最大 order → 全空', 6, [])
check('水位超过最大 order → 全空', 99, [])
check('空列表 → 空', 0, [], [])

if (failures > 0) {
  console.error(`\n❌ filterNotifyItems 判定 ${5 - failures}/5 通过`)
  process.exit(1)
}
console.log('\n✅ filterNotifyItems 判定 5/5 通过')
