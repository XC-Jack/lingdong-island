# SPEC：预览反馈第二轮（重复浮层收尾 / 置物架滚动条 / 通知改成总开关）

- 建立日期：2026-11-30
- 任务分支：`fix-preview-feedback`（基线 `shelf-folders`，叠在四功能栈最上面）
- 来源：用户 2026-11-30 第二次预览反馈（三张截图）。

## 一、目标

1. 重复浮层下方的说明小字「看的乱糟糟的」，删掉；「结束日期」整行点不开，改成整行可点。
2. 置物架容器上多出一条原生竖向滚动条，删掉。
3. 通知不要按应用分类免打扰：「要么通知要么不通知就行……别分了」，改成一个全局「通知进岛」开关。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/renderer/src/App.tsx` | 删除重复浮层说明小字 `.repeat-pop-hint`；「结束日期」整行改成 `<button data-repeat-until>`，点行内任何位置都打开月历；通知页读 `notifyList().enabled`，关闭时空态显示「通知已关闭」 |
| `src/renderer/src/settings/SettingsApp.tsx` | 删除逐应用免打扰列表与 `notifyApps()` 相关逻辑；「通知」卡片改成一个「通知进岛」开关（`data-notify-in-island`），默认开 |
| `src/main/prefsStore.ts` | 偏好 `notifyMutedApps: string[]` 改为 `notifyInIsland?: boolean`；删除数组规范化，`load()` / `applyPatch()` 只收布尔 |
| `src/main/notifyStore.ts` | `filterNotifyItems(list, hiddenUntil)` 只按清空水位过滤；`visibleItems()` 关掉总开关时返回空；`notify:list` / `notify:refresh` / `notify:clear-all` 返回 `enabled`；删除 `notify:apps`；横幅推送在关闭时不再发 |
| `src/preload/index.ts` | `NotifyListResult.enabled`；删除 `notifyApps()`；`PrefsShape.notifyInIsland`；删除 `notifyMutedApps` |
| `src/renderer/src/styles.css` | 重复浮层 `.repeat-pop-until` 改为整行按钮样式、新增 `.repeat-until-value`；删除 `.repeat-until-btn` / `.repeat-pop-hint`；`.shelf-drop` 设 `scrollbar-width:none` 与 `::-webkit-scrollbar{display:none}` |
| `scripts/e2e-notify-filter.mjs` | 重写为 N1–N4：默认开、设置单开关、关闭后列表空/未读 0/刷新空、再打开恢复 |
| `scripts/verify-notify-filter.mjs` | 改为 2 参数 `filterNotifyItems`，只测清空水位（5 组） |
| `scripts/e2e-preview-feedback.mjs` | P1 去掉说明小字断言、加「整行是按钮且点文字能开月历」；P4 改为「只有一个总开关、无按应用行」；新增 P5 置物架无原生滚动条 |
| `docs/facts/功能清单.md`、`docs/facts/数据规则.md`、`docs/facts/用户角色与用户故事.md`、`docs/状态.md` | 同步行为、偏好字段与状态 |

不改：重复规则的数据结构与判定；通知库读取、通知页分组与点击打开来源；置物架其余交互；清空/已读水位逻辑。

## 三、预期行为

1. **重复浮层**：选中任一重复档后，浮层只保留规则按钮与「结束日期 不限/几月几日」一行，不再有说明小字；整行是按钮（铺满整行），鼠标点文字或空白处都能打开结束日期月历；tooltip 仍是「最后一次重复的日期（含当天）；不限则一直重复」。
2. **置物架滚动条**：大图标视图内容比容器高 1px 时不再画 Windows 原生竖滚动条，容器也不为滚动条留宽度；滚轮/拖拽行为不变。
3. **通知总开关**：设置 → 常规 →「通知」卡片只有一行「通知进岛」开关，默认开；关掉后所有应用的通知都不进岛（通知页、未读红点、收起态横幅均无），系统通知中心不受影响。通知页关闭时显示「通知已关闭 / 在设置 → 常规里重新打开」。
4. **兼容旧偏好**：旧 `prefs.json` 里的 `notifyMutedApps` 字段被忽略并可被清掉；没有 `notifyInIsland` 按开处理。
5. **立即生效**：点开关立即写 `prefs.json.notifyInIsland`，通知页重新拉取即反映；无需重启。

## 四、必要依赖

无新增依赖。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 重复浮层无 `.repeat-pop-hint`；`[data-repeat-until]` 是 `<button>`、宽度 ≥ 父容器 95%；点行内文字能打开月历；月历下沿 ≤ 窗口高 |
| A3 | `.shelf-drop` 计算样式 `scrollbar-width: none`，`offsetWidth - clientWidth < 1` |
| A4 | 设置里 `[data-notify-in-island]` 恰好 1 个、`[data-muted-app]` 为 0；关闭后 `notifyList()` 返回 `enabled:false`、`items:[]`、`unread:0`；重新打开恢复 |
| A5 | `verify-notify-filter` 5/5；`e2e-notify-filter`、`e2e-preview-feedback` 通过；`e2e-repeat-schedule`、`e2e-time-picker-wheel`、`e2e-shelf-batch`、`e2e-shelf-missing`、`e2e-shelf-view-pref`、`e2e-settings-shell`、`e2e-notify-clear` 回归通过 |

## 六、不做什么

- 不保留按应用免打扰（用户明确要求去掉）。
- 不把通知页的分组也拆掉：本轮「别分了」指设置里的按应用分类；通知页仍按应用堆叠一层。
- 不做免打扰时段、关键词过滤。
- 不顺手改其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/verify-notify-filter.mjs` | 5/5 通过 [实测]：不清空/清空水位、边界、空列表 |
| `node scripts/e2e-notify-filter.mjs` | `E2E NOTIFY-FILTER PASS`（N1–N4）[实测]：关闭后 `enabled:false items:0 unread:0`，偏好写 `notifyInIsland:false`，重新打开回显开 |
| `node scripts/e2e-preview-feedback.mjs` | `E2E PREVIEW-FEEDBACK PASS`（P1–P5）[实测]：结束日期整行按钮宽度占比 0.967、无说明小字、月历下沿 229.2 < 窗口 233；待办滚轮 46.7；置物架横滚/箭头 92；通知设置 1 个开关 / 0 个按应用行；置物架 `scrollbar-width:none`、滚动条占宽 0 |
| `node scripts/e2e-repeat-schedule.mjs` | PASS（R1–R7）[实测] |
| `node scripts/e2e-time-picker-wheel.mjs` | PASS（W1–W4）[实测] |
| `node scripts/e2e-shelf-batch.mjs` | PASS（B1–B9）[实测] |
| `node scripts/e2e-shelf-missing.mjs` | PASS（A1–A8）[实测] |
| `node scripts/e2e-shelf-view-pref.mjs` | PASS（A1–A6）[实测] |
| `node scripts/e2e-settings-shell.mjs` | PASS（60 过 / 0 败）[实测] |
| `node scripts/e2e-notify-clear.mjs` | PASS（7 过 / 0 败）[实测] |

**未验证的范围**：
- 真实鼠标点击/滚轮手感（e2e 用合成事件或脚本 click）。
- 旧 `prefs.json` 里残留的 `notifyMutedApps` 在真实升级路径上的清理（代码只忽略，不主动提示）。
- 真实通知到达时关闭开关是否完全不弹横幅（需要第三方应用在测试期间发通知）。
- 安装版：未重新打包（仍 0.6.10）。

**代码提交**：功能提交 = **`180c511`**（分支 `fix-preview-feedback`）；其后仅文档改动。

**后续修订（2026-11-30，第三轮预览反馈）**：通知卡顶部说明与行副标题已按用户要求删除，只留「通知进岛」一行，见 `SPEC-preview-feedback-3`；本轮 N2/P4 里对说明文案的断言随之取消。

## 八、验收记录（2026-11-30）

**验收方**：独立验收会话（fresh context，未参与实现）。**对象提交**：`4669936`。**完整报告**：`.tmp/独立验收-0.6.11.md`。

| 编号 | 结果 | 证据 |
|---|---|---|
| A1 | ✅ | typecheck/build EXIT=0 [实测] |
| A2 | ✅ | P1：`hint:null`、`tag:BUTTON`、宽占比 0.967、`calBottom 228.23 < 233` [实测] |
| A3 | ✅ | P5：`scrollbarWidth:none`、`gutterW:0` [实测] |
| A4 | ✅ | N2/N3/N4（enabled:false/items:0/unread:0，重开恢复）；P4（开关 1、按应用行 0）[实测] |
| A5 | ✅ | `verify-notify-filter` 5/5；9 个 e2e 全 PASS [实测] |

**统计：5/5 ✅。结论：通过。** 未覆盖：真实通知到达时关开关不弹横幅、旧 `notifyMutedApps` 真实升级清理路径。
