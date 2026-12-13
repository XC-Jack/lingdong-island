# SPEC：其它定时提醒（久坐 / 护眼 / 自定义）

## 一、目标

用户 2026-12-13 提出：不只想被提醒喝水，长期久坐也需要按时提醒，希望和喝水一样按间隔弹通知。经确认选择「通用多条提醒」方向，但为避免推倒现有喝水与测试，喝水保持原样，另加一组「其它提醒」。

## 二、修改范围

- `src/shared/types.ts`：新增 `FocusReminder`、`MAX_REMINDERS`，`FocusState` 增加 `reminders`。
- `src/main/focusStore.ts`：`focus.json` 增加 `reminders` 数组；归一化、跨天、到点检查、四个 IPC 动作（增 / 改 / 删 / 重置）。
- `src/preload/index.ts`：暴露 `focusReminderAdd / Update / Remove / Reset`。
- `src/renderer/src/settings/FocusSection.tsx`：在「喝水」卡片下新增「其它提醒」卡片。
- 新增 `scripts/e2e-reminders.mjs`。
- 同步 `docs/facts/功能清单.md`、`docs/facts/数据规则.md`、`docs/状态.md`。
- 托盘菜单**不加**新项；喝水逻辑、专注逻辑不动。

## 三、预期行为

- 「其它提醒」最多 **3 条**，每条有：名称（1–20 字）、间隔（30 / 45 / 60 / 90 / 120 分钟）、开关、上次提醒时间（内部字段）。
- 新增提醒默认开启，并从添加时刻开始计时，不立即弹。
- 到点弹系统通知：标题是提醒名称，正文「距离上次已经 N 分钟，该<名称>了。」；点通知等于「已完成」，把该条重新计时。
- 只在 08:00–22:00 提醒；窗外不推进计时。
- 开关从关到开时从打开时刻重新计时；关闭期间不弹、不计时。
- 跨天把 `lastRemindedAt` 清空，第二天从第一次 tick 重新计时，不在早上集中补弹。
- 删除提醒只删配置，不影响喝水与专注。
- 数据兼容：旧 `focus.json` 没有 `reminders` 时按空数组；喝水字段原样保留。

## 四、必要依赖

无新增依赖，复用 Electron `Notification`、现有每秒 tick、`ISLAND_WATER_HOUR_OVERRIDE` 与 `ISLAND_NO_FOCUS_NOTIFY` 测试钩子。

## 五、验收条件

1. `npm run typecheck` / `npm run build` EXIT=0。
2. 设置页「专注·喝水」出现「其它提醒」卡片，可添加预设（起身活动 / 护眼休息）与自定义名称，最多 3 条。
3. 每条可切换开关、改间隔、删除；改动立即写 `focus.json`。
4. 到点弹通知且 `lastRemindedAt` 推进；点击通知后重置；窗外不推进。
5. 喝水与专注的现有行为、杯数、托盘菜单不受影响。
6. `focus.json` 旧数据（只有 `session` / `water`）能正常读取，不丢喝水设置。

## 六、不做什么

- 不做久坐时长统计、连续天数、健康报表。
- 不做按星期几、任意 cron 时间、静音时段自定义。
- 不做「坐 / 休」循环计时。
- 不改托盘菜单、不加岛内页面。
- 不把喝水迁进新数组（保持现有 `water` 字段）。

## 七、自检记录（2026-12-13）

- `npm run typecheck` / `npm run build` EXIT=0 `[实测]`。
- 新增 `scripts/e2e-reminders.mjs` 并运行 **PASS** `[实测]`：A 新增与旧数据兼容（杯数 5 保留）、B 上限 3 条、C 改间隔、D 重置推进时间、E 移除、F 09:00 窗内到点推进、G 03:00 窗外不推进、H 关到开重新计时。
- 设置页 UI 探针 `[实测]`：卡片与两个预设按钮、自定义输入都在；点预设出现一行「起身活动」，改间隔显示「每 90 分钟提醒」，关闭后显示「已关闭」，移除后行数减少；`focus.json` 的 `reminders` 与杯子数同步正确。
- 未验证：真实 Windows 通知的点击事件（`Notification` 点击不在 DOM 内，只验证了同一个 `resetReminder` 路径）；通知本身由 `ISLAND_NO_FOCUS_NOTIFY=1` 静音，未单独弹真实提醒。
