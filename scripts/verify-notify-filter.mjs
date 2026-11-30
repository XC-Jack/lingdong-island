// verify-notify-filter.mjs：SPEC-notify-filter 的过滤判定离线验证（不需要起 Electron）。
//
// 直接从 src/main/notifyStore.ts 抽取 filterNotifyItems() 源码执行，避免测试与实现各写一份。
// 覆盖：清空水位、免打扰应用精确匹配、大小写/空格不误伤、空名单、重复名单。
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
    'function filterNotifyItems(list, hiddenUntil, mutedApps) {'
  )
const filterNotifyItems = new Function(`${js}; return filterNotifyItems`)()

const item = (id, app, order) => ({ id, app, order, icon: null, title: 't', body: '', arrival: 0, launch: null })
const list = [
  item(1, 'QQ', 1),
  item(2, 'WeChat', 2),
  item(3, 'QQ', 3),
  item(4, 'WeChat', 4),
  item(5, 'Explorer', 5),
  item(6, 'wechat', 6)
]

let failures = 0
const check = (name, hidden, muted, expectIds) => {
  const got = filterNotifyItems(list, hidden, muted).map((i) => i.id)
  const ok = JSON.stringify(got) === JSON.stringify(expectIds)
  if (!ok) failures += 1
  console.log(`${ok ? '✅' : '❌'} ${name}：${JSON.stringify(got)}${ok ? '' : `（期望 ${JSON.stringify(expectIds)}）`}`)
}

check('不设水位、不过滤 → 全部', 0, [], [1, 2, 3, 4, 5, 6])
check('清空水位 3 → 只留 order>3', 3, [], [4, 5, 6])
check('过滤 QQ（精确匹配）', 0, ['QQ'], [2, 4, 5, 6])
check('过滤 QQ + WeChat', 0, ['QQ', 'WeChat'], [5, 6])
check('大小写敏感：wechat 不误伤 WeChat', 0, ['wechat'], [1, 2, 3, 4, 5])
check('带空格的名字不命中', 0, [' QQ '], [1, 2, 3, 4, 5, 6])
check('重复名单无副作用', 0, ['QQ', 'QQ'], [2, 4, 5, 6])
check('水位与过滤同时生效', 2, ['QQ'], [4, 5, 6])

if (failures > 0) {
  console.error(`\n❌ filterNotifyItems 判定 ${8 - failures}/8 通过`)
  process.exit(1)
}
console.log('\n✅ filterNotifyItems 判定 8/8 通过')
