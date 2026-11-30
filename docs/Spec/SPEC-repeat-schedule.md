# SPEC：日程重复（每天 / 每周 / 每月）

- 建立日期：2026-11-30
- 任务分支：`repeat-schedule`（基线 `main` = `a9f43b2`）
- 代码提交：`5114cbc`
- 来源：`docs/功能候选池.md` IDEA-05，用户 2026-11-30 选定「这些直接全部一起做」。

## 一、目标

日程支持按「每天 / 每周 / 每月」重复。到新的一天时，重复日程自动出现在当天，完成状态与提醒状态重置，不需要手动再加一条；可设结束日期，到结束日期后不再重复。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/shared/types.ts` | 新增 `ScheduleRepeat = 'none' \| 'daily' \| 'weekly' \| 'monthly'` 与 `SCHEDULE_REPEATS` 白名单 |
| `src/main/scheduleStore.ts` | `ScheduleItem` 加 `repeat`、`repeatUntil`、`repeatDay`（每月锚点几号；旧数据缺失按 `none` / `null`）；新增纯函数 `nextRepeatDay()` 与 `rollRepeats()`；每次提醒检查与列表读取时把过期的重复日程滚到下一个匹配日；新增/编辑支持重复字段；清除已完成跳过重复日程 |
| `src/main/importStore.ts` | 导入时校验重复字段，非法值回落 `none` / `null` |
| `src/preload/index.ts` | `ScheduleItem` 类型与 `scheduleAdd` / `scheduleEdit` 签名加重复字段 |
| `src/renderer/src/App.tsx` | 待办页添加行新增「重复」按钮与浮层（不重复 / 每天 / 每周 X / 每月 N 日 + 可选结束日期）；列表与日程页显示重复徽标 |
| `src/renderer/src/styles.css` | 重复浮层与徽标样式 |
| `scripts/e2e-repeat-schedule.mjs`（新建） | e2e：添加重复日程、跨天滚动、结束日期、清除已完成不删重复项 |
| `scripts/verify-repeat-schedule.mjs`（新建） | 离线验证 `nextRepeatDay()` 日期推算（跨月、闰年、月末收口） |
| `docs/facts/数据规则.md`、`docs/facts/功能清单.md`、`docs/facts/用户角色与用户故事.md`、`docs/功能候选池.md`、`docs/状态.md` | 同步事实与状态 |

不改：不做「每周几多选」「每月最后一天」「跳过某一次」「重复日程的历史记录」；不做事后修改重复规则的入口（双击仍只改文字，要改规则可删除重建）；不改日历只标下一次的展示方式。

## 三、预期行为

1. **设置重复**：待办页添加行「重复」按钮打开浮层，四档：不重复 / 每天 / 每周（按所选日期取星期几）/ 每月（按所选日期的几号）。选重复后可再选结束日期（含当天），默认不限。添加时随日程一起保存。
2. **跨天滚动**：重复日程所在日期早于今天时，自动滚到下一个匹配日（不会一次生成多条历史），`done`、`reminded`、`lastRemindedAt` 重置。应用启动、每分钟提醒检查、日程列表读取时都会做这件事。
3. **日期推算**：每天 = +1 天；每周 = +7 天；每月 = 下一个月的同一天，目标月没有这一天时取该月最后一天（如 1 月 31 日 → 2 月 28/29 日）。之后仍按原规则继续。
4. **结束日期**：若下一个匹配日晚于结束日期，停止重复（`repeat` 置 `none`），条目留在最后一次的日期上，不再滚动。
5. **提醒**：沿用全局提醒规则。重复日程滚到当天后，到点提醒、补提醒、`done` 不提醒等行为与非重复日程一致。
6. **清除已完成**：待办页「清除已完成」只清非重复日程；重复日程即使今天已完成也保留（明天还要用）。界面上的计数同步排除重复日程。
7. **旧数据兼容**：缺 `repeat` 的按 `none`，缺 `repeatUntil` 的按 `null`，行为与现在完全相同。
8. **导入**：重复字段随备份导入；非法值回落 `none` / `null`。
9. **删除**：删除重复日程即删除整条重复规则。
10. **边界**：结束日期早于开始日期时按「不设结束日期」处理；滚动循环有上限（5000 次）防止坏数据卡死。

## 四、必要依赖

无新增依赖。复用现有日程存储、提醒定时器、`MonthCalendar` 与自绘浮层样式。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 待办页可把一条日程设为每天 / 每周 / 每月，并可选结束日期；列表显示对应徽标 |
| A3 | 每天重复：昨天创建的条目在启动/刷新后出现在今天，`done=true` 被重置为 false |
| A4 | 每周、每月推算正确（含跨月与 1 月 31 日 → 2 月末） |
| A5 | 设了结束日期：下一个匹配日超过结束日期后 `repeat` 变 `none`，不再前进 |
| A6 | 重复日程到点仍按全局间隔提醒；完成后当天不再提醒 |
| A7 | 「清除已完成」不删除重复日程 |
| A8 | 旧数据（无 repeat 字段）行为不变 |
| A9 | 导入保留重复字段，非法值回落默认 |
| A10 | `node scripts/e2e-repeat-schedule.mjs`、`node scripts/verify-repeat-schedule.mjs` 通过；`e2e-schedule`、`e2e-import` 回归通过 |

## 六、不做什么

- 不做「每周几多选」「每月最后一天」「每 N 天」「跳过某一次」。
- 不做重复日程的历史完成记录（只保留当前这一次）。
- 不做日历上展示整段重复的每一天（日历只标下一次匹配日）。
- 不做已有日程的重复规则编辑入口。
- 不顺手改其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/verify-repeat-schedule.mjs` | `nextRepeatDay 判定 10/10 通过` [实测]：每天跨月/跨年、每周、1/31→2/28（平年）、1/31→2/29（闰年）、2/28→3/31、锚点缺失、12 月跨年 |
| `node scripts/e2e-repeat-schedule.mjs` | `E2E REPEAT-SCHEDULE PASS`（R1–R7）[实测]：每天跨天重置、每周/每月滚动与锚点、结束日期停止、旧数据不变、添加/编辑与非法值回落、清除已完成保留重复项、界面徽标/四档浮层/界面添加 |
| `node scripts/e2e-schedule.mjs` | PASS [实测] |
| `node scripts/e2e-schedule-edit.mjs` | PASS [实测] |
| `node scripts/e2e-todo-today.mjs` | PASS [实测] |
| `node scripts/e2e-clear-done.mjs` | PASS [实测] |
| `node scripts/e2e-schedule-remind.mjs` | PASS [实测] |
| `node scripts/e2e-import.mjs` | 47 过 / 0 败 [实测] |

**未验证的范围**：
- 真实跨零点自动滚动：用「昨天日期的种子数据 + 启动后列表读取」验证滚动逻辑，没有让应用真的开着过午夜。
- 安装版：未打包、未安装（仍 0.6.10）。
- 多 DPI / 多显示器下重复浮层观感；每周/每月重复在日历上只标下一次匹配日（已写明不做整段展示）。
- 重复日程的结束日期选择器：只验证了浮层与数据，没有逐个点日期确认取值观感。

## 八、验收记录（2026-11-30）

**验收方**：独立验收会话（fresh context，未参与实现）。**对象提交**：`4669936`。**完整报告**：`.tmp/独立验收-0.6.11.md`。

| 编号 | 结果 | 证据 |
|---|---|---|
| A1 | ✅ | `npm run typecheck`、`npm run build` EXIT=0 [实测] |
| A2 | ✅ | `e2e-repeat-schedule` R7；浮层 `data-repeat-opt` / `data-repeat-until` [实测] |
| A3 | ✅ | R1；`rollRepeats()` 重置 done/reminded/lastRemindedAt [实测] |
| A4 | ✅ | `verify-repeat-schedule` 10/10（含闰年、锚点 31 回 3/31）；R2 [实测] |
| A5 | ✅ | R3；超过 `repeatUntil` 置 none [实测] |
| A6 | ✅ | `e2e-schedule-remind` R1–R6 [实测] |
| A7 | ✅ | R6 + `e2e-clear-done`；`schedule:clear-done-day` 过滤 `repeat==='none'` [实测] |
| A8 | ✅ | R4；缺字段按 none/null [实测] |
| A9 | ✅ | 代码核对 `importStore.ts:100-111` + `mergeSchedule`；`e2e-import` 47/0（未专门断言 repeat）[实测·代码] |
| A10 | ✅ | 两脚本通过；`e2e-schedule`、`e2e-import` 回归通过 [实测] |

**统计：10/10 ✅。结论：通过。** 未覆盖：真实跨零点（用种子日期验证）、安装版手点、多 DPI 浮层观感。
