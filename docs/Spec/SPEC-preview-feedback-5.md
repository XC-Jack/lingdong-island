# SPEC：预览反馈第五轮（通知行位置与名称）

- 建立日期：2026-11-30
- 任务分支：`fix-preview-feedback`（基线 `shelf-folders`，叠在四功能栈最上面）
- 来源：用户 2026-11-30 第五次预览反馈：「通知放开机自启的上面，名字就是通知就行」。

## 一、目标

1. 常规卡里的通知开关移到「开机自启」上面，成为卡片第一行。
2. 开关名称由「通知进岛」改为「通知」。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/renderer/src/settings/SettingsApp.tsx` | 通知 Row 从常规卡末尾移到「开机自启」之前；`label` / `aria-label` 改为「通知」；给开机自启开关加 `data-autostart` 稳定选择器（避免测试再抓到通知开关） |
| `scripts/e2e-notify-filter.mjs` | N2 断言标签等于「通知」、且排在「开机自启」上面 |
| `scripts/e2e-preview-feedback.mjs` | P4 同样断言名称与顺序 |
| `scripts/e2e-settings-shell.mjs` | S3/S9 的 `.set-switch` 选择器改为 `[data-autostart]`（通知开关排第一后，原来的「取第一个开关」会误点通知） |
| `docs/facts/功能清单.md`、`docs/状态.md`、`docs/Spec/SPEC-preview-feedback-4.md` | 同步行为与状态 |

不改：通知总开关的偏好字段 `notifyInIsland`、主进程过滤逻辑、通知页空态文案。

## 三、预期行为

1. 设置 → 常规卡第一行是「通知」+ 开关，第二行才是「开机自启」。
2. 开关语义不变：关掉后所有应用通知都不进岛；默认开。
3. 卡内其余顺序不变：版本+更新 → 数据文件夹 → 数据备份。

## 四、必要依赖

无新增依赖。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 通知行 `.set-label` 文本等于「通知」；常规卡行顺序为 `通知 → 开机自启 → 版本 … → 数据文件夹 → 数据备份` |
| A3 | `e2e-notify-filter`、`e2e-preview-feedback`、`e2e-settings-shell` 通过；其余回归通过 |

## 六、不做什么

- 不改通知开关的存储与过滤逻辑。
- 不调整常规卡其它行的顺序。
- 不顺手改其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/e2e-notify-filter.mjs` | `E2E NOTIFY-FILTER PASS`（N1–N4）[实测]：`label:"通知"`，行顺序 `["通知","开机自启","版本 0.6.10","数据文件夹","数据备份"]` |
| `node scripts/e2e-preview-feedback.mjs` | `E2E PREVIEW-FEEDBACK PASS`（P1–P7）[实测]：P4 同一行顺序 |
| `node scripts/e2e-settings-shell.mjs` | PASS（60 过 / 0 败）[实测]；首跑 58/2 是因为测试用「第一个开关」误抓了通知开关，已改用 `[data-autostart]` 后全过 |
| `node scripts/e2e-repeat-schedule.mjs`、`e2e-time-picker-wheel`、`e2e-shelf-batch`、`e2e-shelf-missing`、`e2e-shelf-view-pref`、`e2e-notify-clear` | 均 PASS [实测] |

**未验证的范围**：
- 真实窗口中通知开关放第一行的观感。
- 安装版：未重新打包（仍 0.6.10）。

**代码提交**：功能提交 = **`56e9507`**（分支 `fix-preview-feedback`）；其后仅文档改动。

## 八、验收记录（2026-11-30）

**验收方**：独立验收会话（fresh context，未参与实现）。**对象提交**：`4669936`。**完整报告**：`.tmp/独立验收-0.6.11.md`。

| 编号 | 结果 | 证据 |
|---|---|---|
| A1 | ✅ | typecheck/build EXIT=0 [实测] |
| A2 | ✅ | N2/P4：`labels:["通知","开机自启","版本 0.6.11","数据文件夹","数据备份"]` [实测] |
| A3 | ✅ | `e2e-notify-filter`、`e2e-preview-feedback`、`e2e-settings-shell` 60/0 及其余回归全 PASS [实测] |

**统计：3/3 ✅。结论：通过。** 未覆盖：真实窗口首行观感。
