# SPEC：日程重复提醒（全局设置）

- 建立日期：2026-11-30
- 任务分支：`schedule-repeat-remind`（基线 `fix-time-picker-wheel`，即 `main` + 时间面板滚轮修复）
- 代码提交：`ba6d945`；合并：`a35af53`
- 来源：用户 2026-11-30 预览后的反馈——「看起来好像很实用但实际没有，我觉得不用这样子设计，在设置里面设置一个提醒，就是全条通用的，这样过点了，就按要求补提醒就行了，没必要单独每一条这样弄」。

> 设计变更：初版（分支 `schedule-snooze`，已废弃）是每条日程单独「稍后 5/10 分钟」。用户明确否掉，改成**设置里一条全局规则**：日程到点提醒后若仍未完成，按设定的间隔继续提醒，直到勾掉或换天。不再有逐条按钮。

## 一、目标

在设置「常规」里增加「日程提醒」一条全局规则：日程到点弹一次通知后，如果一直没勾掉，按用户选的间隔（不重复 / 每 5 / 10 / 15 / 30 分钟）继续补提醒；默认每 10 分钟。所有日程共用这一条规则，不需要逐条操作。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/shared/types.ts` | 新增 `ScheduleRemindEvery`（`0 \| 5 \| 10 \| 15 \| 30`）与 `SCHEDULE_REMIND_EVERY` 白名单 |
| `src/main/prefsStore.ts` | `PrefsShape` 新增 `scheduleRemindEvery`；白名单校验（非法/缺失按默认 10）；`load()` / `save()` 同步 |
| `src/main/scheduleStore.ts` | `ScheduleItem` 新增 `lastRemindedAt: number \| null`（上次提醒的毫秒时间戳，旧数据缺失按 null）；新增纯函数 `remindDecision()`（first / repeat / none）供提醒循环与离线验证共用；`remindDue()` 按 `getPrefs().scheduleRemindEvery` 决定首次/补提醒；补提醒文案区分「还没完成」；e2e 测试口 `ISLAND_SCHEDULE_TICK_MS`、`ISLAND_NO_SCHEDULE_NOTIFY`（仅 e2e 设，生产不设） |
| `src/main/importStore.ts` | 导入日程时 `reminded=false`、`lastRemindedAt=null`（与既有 `reminded` 重置同一理由） |
| `src/preload/index.ts` | `ScheduleItem` 类型加 `lastRemindedAt`；`PrefsShape` 加 `scheduleRemindEvery` |
| `src/renderer/src/settings/SettingsApp.tsx` | 「常规」新增「日程提醒」卡片：不重复 / 每 5 分钟 / 每 10 分钟 / 每 15 分钟 / 每 30 分钟；点选立即生效并落 `prefs.json` |
| `scripts/e2e-schedule-remind.mjs`（新建） | e2e：设置卡片选项写偏好；到点首次提醒后按间隔补提醒；已勾掉不补；不重复档不补 |
| `scripts/verify-schedule-remind.mjs`（新建） | 离线验证 `remindDecision()` 判定矩阵（从源码抽取执行） |
| `docs/facts/数据规则.md` | 记录 `lastRemindedAt`、全局间隔偏好、导入重置 |
| `docs/facts/功能清单.md` | 日程提醒一节改写为「到点 + 按间隔补提醒」 |
| `docs/facts/用户角色与用户故事.md` | US-012 现状与缺口更新 |
| `docs/功能候选池.md` | IDEA-04 状态改「已立项」→ 合并后「已做」 |
| `docs/状态.md` | 本轮记录 |

不改：不做逐条「稍后」按钮（用户否掉的初版，代码未保留）；不改通知气泡本身；不改 60 秒检查周期（e2e 用环境变量缩短，仅测试）；不改备份格式版本（新字段随原始条目进出）。

## 三、预期行为

1. **设置入口**：设置 → 常规 → 「日程提醒」卡片，五个档位：`不重复`、`每 5 分钟`、`每 10 分钟`、`每 15 分钟`、`每 30 分钟`。默认 `每 10 分钟`（缺失或非法值回落 10）。点选立即保存，岛无需重启。
2. **首次提醒**：今天、有时间、未完成、时间已到的日程，到点弹一次系统通知（与现在一致），记 `lastRemindedAt = 当前时间`。
3. **补提醒**：首次提醒后仍未勾掉，且距 `lastRemindedAt` 已达到设定间隔 → 再弹一次，更新 `lastRemindedAt`；如此循环直到勾掉或日期不再是今天。补提醒正文写「还没完成」以区别于首次。
4. **不重复**：档位为 `0` 时只在到点提醒一次，不补。
5. **已完成不提醒**：`done` 的日程任何时刻都不弹（沿用上一轮修正）。
6. **改时间/日期**：`schedule:edit` 改 `time` 或 `day` 时重置 `reminded=false`、`lastRemindedAt=null`，新时间重新计时。
7. **旧数据兼容**：`lastRemindedAt` 缺失时，若 `reminded=true`，按「今天该条时间的到点时刻」当作上次提醒时间；如果已超过间隔，下一次检查就补一次，否则等间隔到了再补。不会因为升级瞬间集中弹一堆。
8. **重启保持**：`lastRemindedAt` 落盘；重启后继续按间隔补提醒。
9. **导入**：`lastRemindedAt` 一律置 `null`、`reminded=false`（别的机器的时间戳无意义），备份版本仍为 v2。
10. **失败/边界**：非法档位按默认 10；写盘失败沿用 store「不抛给界面」约定；通知失败不影响计时字段落盘。

## 四、必要依赖

无新增依赖。复用原生 `Notification`、既有 60 秒定时器与 `prefsStore.getPrefs()`。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 设置 → 常规出现「日程提醒」五个档位；点任一档后 `prefs.json.scheduleRemindEvery` 等于该值，重开设置窗口仍选中 |
| A3 | 默认（缺失）为 10；非法值（如 7）回落 10 |
| A4 | 到点未完成 → 首次提醒，`lastRemindedAt` 写入；未到间隔不补；到达间隔 → 补提醒并更新时间 |
| A5 | `done=true` 的日程到点/过点都不提醒，`lastRemindedAt` 不变 |
| A6 | 档位 0（不重复）：只首次提醒，之后不补 |
| A7 | 改 `time` / `day` 后 `reminded=false`、`lastRemindedAt=null` |
| A8 | 旧数据 `reminded=true` 且无 `lastRemindedAt`：按到点时刻计算，未超间隔不立刻补 |
| A9 | 导入日程 `lastRemindedAt` 为 null |
| A10 | `node scripts/e2e-schedule-remind.mjs` 通过；`e2e-import`、`e2e-settings-shell` 回归通过 |

## 六、不做什么

- 不做逐条「稍后」按钮（用户已否决）。
- 不做按条目的自定义间隔、不做暂停提醒按钮。
- 不改通知气泡、不加声音/振动选项。
- 不改统计口径、不改日程页布局。
- 不顺手改与本次无关的其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/verify-schedule-remind.mjs` | `remindDecision 判定 12/12 通过` [实测]：首次、未到点、已完成、非今天、无时间、间隔未到/已到、不重复档、旧数据 5 分钟/12 分钟/不重复档 |
| `node scripts/e2e-schedule-remind.mjs` | `E2E SCHEDULE-REMIND PASS`（R1–R6）[实测]：非法 7 回落 10；首次写 `lastRemindedAt`；11 分钟前提醒过 → 补提醒并更新；已完成/未来时间不动；设置卡片点 5/0 落盘并选中；改日期清空 `reminded`/`lastRemindedAt` |
| `node scripts/e2e-import.mjs` | 47 过 / 0 败 [实测]（新增 I4「lastRemindedAt 强制 null」） |
| `node scripts/e2e-settings-shell.mjs` | 60 过 / 0 败 [实测] |

**测试方法说明 [实测]**：`e2e-schedule-remind` 用两个仅 e2e 设的环境变量——`ISLAND_SCHEDULE_TICK_MS=400` 把提醒检查缩到 0.4 秒、`ISLAND_NO_SCHEDULE_NOTIFY=1` 不真弹系统通知，避免等分钟级并打扰桌面；生产不设这两个变量，走 60 秒检查与真实通知。设置窗口是独立渲染进程，脚本按 `settings.html` 连接第二个 CDP target。

**界面检查 [实测]**：隔离数据实拍设置卡片 `.tmp/settings-remind.png`：五档齐全、默认选中「每 10 分钟」。

**未验证的范围**：
- 真实等待 10 分钟看补提醒系统通知：计时与判定已用 0.4 秒 tick 验证，`Notification` 调用的代码路径未改、但补提醒文案未在真实气泡里看过。
- 安装版：未打包、未安装（仍 0.6.10）。
- 多 DPI / 多显示器下设置卡片观感。
- 用户在补提醒间隔内手动改偏好为更小值的行为（下一拍按新值判断，未专门造例）。
