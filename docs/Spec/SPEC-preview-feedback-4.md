# SPEC：预览反馈第四轮（常规设置收成一块 / 版本与更新合并）

- 建立日期：2026-11-30
- 任务分支：`fix-preview-feedback`（基线 `shelf-folders`，叠在四功能栈最上面）
- 来源：用户 2026-11-30 第四次预览反馈（常规页底部截图）。

## 一、目标

常规页底部这一段「开机自启 / 版本 / 更新 / 数据文件夹 / 数据备份」加一个单独的通知卡，看起来碎；用户要求「这一块整理到一起去，版本和更新合在一起」：

1. 版本号与更新状态/按钮合并为一行，不再分两行。
2. 「通知进岛」开关从单独一张卡收进这块常规卡，整段只剩一张卡。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/renderer/src/settings/SettingsApp.tsx` | 删除独立的「版本」行，把版本号并进更新行标签（「版本 0.6.10」）；通知开关 Row 移进常规主卡，删除单独的通知卡 |
| `scripts/e2e-notify-filter.mjs` | N2 改为按通知 Row 取标签/副标题，并断言它与「数据备份」等同卡 |
| `scripts/e2e-preview-feedback.mjs` | P4 同样按 Row 取；新增 P7：版本号只在更新行出现、无单独「更新」行、按钮与版本号同一行 |
| `docs/facts/功能清单.md`、`docs/状态.md`、`docs/Spec/SPEC-preview-feedback-3.md` | 同步行为与状态 |

不改：更新检查/下载/安装逻辑；开机自启；数据文件夹与数据备份行为；通知总开关的偏好与主进程过滤。

## 三、预期行为

1. **版本与更新一行**：常规卡里只有一行左侧显示「版本 X.Y.Z」，下方必要时显示更新状态说明与「连不上？…」提示；右侧仍是检查更新/下载/取消/直接下载等按钮组（按钮数量随更新状态变化）。
2. **整段一张卡**：开机自启、版本+更新、数据文件夹、数据备份、通知进岛都在同一张 `.set-card` 里，通知不再单独成卡；通知行仍只有「通知进岛」+ 开关，无解释小字。
3. **行为不变**：各按钮、开关点击后的结果与偏好写入与上一轮一致。

## 四、必要依赖

无新增依赖。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | `.set-row-update .set-label` 文本匹配 `版本 <数字>`；全页没有单独文本为「更新」的 `.set-label`；更新按钮在该行内 |
| A3 | 通知开关所在 `.set-card` 同时包含「数据备份」等常规行；通知行无 `.set-note` / `.set-hint` |
| A4 | `e2e-notify-filter`、`e2e-preview-feedback` 通过；`e2e-repeat-schedule`、`e2e-time-picker-wheel`、`e2e-shelf-batch`、`e2e-shelf-missing`、`e2e-shelf-view-pref`、`e2e-settings-shell`、`e2e-notify-clear` 回归通过 |

## 六、不做什么

- 不改更新检查的周期、按钮状态机与失败提示。
- 不调整常规页其它卡片（全屏、时钟、日程提醒、音乐）的分组。
- 不顺手改其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/e2e-notify-filter.mjs` | `E2E NOTIFY-FILTER PASS`（N1–N4）[实测]：通知行 `label:"通知进岛" note:null hint:null`；同卡行 `["开机自启","版本 0.6.10","数据文件夹","数据备份","通知进岛"]` |
| `node scripts/e2e-preview-feedback.mjs` | `E2E PREVIEW-FEEDBACK PASS`（P1–P7）[实测]：版本/更新 `{versionRows:["版本 0.6.10"], updateOnlyRows:0, sameRowHasCtl:true, ctlButtons:1}` |
| `node scripts/e2e-repeat-schedule.mjs` | PASS（R1–R7）[实测] |
| `node scripts/e2e-time-picker-wheel.mjs` | PASS（W1–W4）[实测] |
| `node scripts/e2e-shelf-batch.mjs` | PASS（B1–B9）[实测] |
| `node scripts/e2e-shelf-missing.mjs` | PASS（A1–A8）[实测] |
| `node scripts/e2e-shelf-view-pref.mjs` | PASS（A1–A6）[实测] |
| `node scripts/e2e-settings-shell.mjs` | PASS（60 过 / 0 败）[实测] |
| `node scripts/e2e-notify-clear.mjs` | PASS（7 过 / 0 败）[实测] |

**未验证的范围**：
- 更新行在「有新版本 / 下载中 / 已就绪」各状态下的按钮组与版本号同行的观感（本轮只验证开发版状态，开发版只有「检查更新」不可用态）。
- 收进同一张卡后常规卡变长的整体观感（需真实窗口滚动查看）。
- 安装版：未重新打包（仍 0.6.10）。

**代码提交**：功能提交 = **`ca022c6`**（分支 `fix-preview-feedback`）；其后仅文档改动。

**后续修订（2026-11-30，第五轮预览反馈）**：通知行已按用户要求移到卡内「开机自启」上面，名称由「通知进岛」改为「通知」，见 `SPEC-preview-feedback-5`。

## 八、验收记录（2026-11-30）

**验收方**：独立验收会话（fresh context，未参与实现）。**对象提交**：`4669936`。**完整报告**：`.tmp/独立验收-0.6.11.md`。

| 编号 | 结果 | 证据 |
|---|---|---|
| A1 | ✅ | typecheck/build EXIT=0 [实测] |
| A2 | ✅ | P7：`versionRows:["版本 0.6.11"]`、`updateOnlyRows:0`、`sameRowHasCtl:true` [实测] |
| A3 | ✅ | N2/P4：通知行与「数据备份」同卡，`note/hint:null` [实测] |
| A4 | ✅ | 9 个 e2e 全 PASS [实测] |

**统计：4/4 ✅。结论：通过。** 未覆盖：更新各状态按钮组同行观感、常规卡加长后的滚动观感。
