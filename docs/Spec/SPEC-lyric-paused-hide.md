# SPEC：暂停时收起歌词条退回普通胶囊

- 日期：2026-11-29
- 分支：`notes-quick-hotkey`
- 关联：SPEC-collapsed-lyric-bar、SPEC-lyric-expand-size

## 1. 目标

用户截图反馈：「我没播放音乐，怎么岛还是这样」——截图里是暂停态的歌词条（播放三角图标 +
最后一句歌词）。旧行为是「有音乐会话就保留歌词条，暂停也不消失」，方便看词/继续播放；
但暂停、或者浏览器 / Rainmeter / 微信等残留的媒体会话会让岛长时间停在一条宽歌词条上，
用户不认这个状态。

目标：**只有正在播放且有歌词时才显示歌词条；暂停立即退回普通胶囊。**

## 2. 修改范围

- `src/renderer/src/App.tsx` 的 `CollapsedStatusRow`：
  - `active` 条件增加 `music.playing === true`；
  - 上报歌词模式的 layout effect 在 `!music.active || !music.playing` 时立即 `onLyricMode(false)`，
    不再等歌词查询结果；最终上报值从 `hasLyric` 改为 `active`；
  - 渲染分支本来就是 `!active` 回落状态组件，无需改结构。
- `scripts/e2e-collapsed-lyric.mjs`：L4/L8 改为「暂停 → 歌词条消失、时钟回来、岛宽 ≤290」，
  恢复播放后歌词条回来；暂停后没有条上的按钮可点，用 `musicControl('toggle')` 恢复。
- 文档：本 SPEC、`SPEC-collapsed-lyric-bar.md`（当前行为一节注明修订）、
  `docs/facts/功能清单.md`、`docs/状态.md`。

## 3. 预期行为

- 播放中 + 有歌词：歌词条，宽 400 视觉 px，右侧按钮显示暂停图标。
- 暂停（包括点歌词条右侧按钮、播放器暂停、会话从 playing 变 false）：**立刻**退回普通胶囊，
  时钟/电量等状态组件回来，岛宽回到 ≤290。
- 恢复播放：歌词条重新出现（歌词有缓存时立即出现），按钮回到暂停图标。
- 无音乐会话、无歌词、查询失败：普通胶囊（与之前一致）。
- 页面管理/展开收起/快捷键不受影响。

## 4. 必要依赖

无。

## 5. 验收条件

1. `npm run typecheck` / `npm run build` 通过。
2. `e2e-collapsed-lyric` 全过：L4 暂停后 `bar=false / lyricMode=false / clock=true / islandW≤290`，
   L4c 恢复后 `bar=true`；L8 点按钮暂停后条消失且不展开，恢复后条回来。
3. 其它歌词条用例（L1/L2/L3/L5/L6/L7/L9）不回归。

## 6. 不做什么

- 不改音乐桥接的源选择/白名单（Rainmeter、抖音等仍会出现在音乐页的音源列表里）。
- 不做「暂停 N 秒后再隐藏」的延迟；暂停即隐藏，行为可预测。
- 不改展开态音乐页/歌词页。

## 7. 自检记录（2026-11-29）

- `npm run typecheck` / `npm run build` EXIT=0。
- `node scripts/e2e-collapsed-lyric.mjs` **PASS 44/0**（L4、L8 按新行为改写；
  L9 歌词态展开/收起同时验证了 `SPEC-lyric-expand-size` 的修复：逐帧岛不超出窗口、
  展开后窗口与岛同尺寸）。
- **未验证**：真实播放器暂停/恢复的实机观感（e2e 用 `ISLAND_FAKE_MUSIC`）；用户截图中
  那条歌词条对应的具体播放器来源。
