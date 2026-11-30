# SPEC：预览反馈第一轮（重复结束日期 / 列表滚动 / 通知应用名 / 置物架横滚）

- 建立日期：2026-11-30
- 任务分支：`fix-preview-feedback`（基线 `shelf-folders`，叠在四功能栈最上面）
- 来源：用户 2026-11-30 预览四项新功能后的反馈与提问。

## 一、目标

修掉预览里看到的四类问题，并让「重复」「结束」的含义在界面上说得清楚：

1. 重复浮层点「不限」后，结束日期日历最后一行被窗口裁掉，看不全。
2. 所有列表的滚轮一次跳太多（原生 delta≈100），会「过掉选不到」；希望一次滚一项。
3. 通知免打扰的应用名像乱码（`{GUID}`、`exe`、`ScreenSketch_8wekyb3d8bbwe`），副标题「通知正常显示」没有信息量。
4. 置物架大图标横向滚动同样是原生 delta，一次跳过好几个图标；希望一次一个。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/main/notifyStore.ts` | 新增 `friendlyAppName()`：已知应用/系统组件映射为中文名，UWP 包名去掉 publisher 哈希，exe 路径取文件名，无法识别的 GUID / `exe` 显示「未知应用」；通知条目新增 `appLabel`（`app` 原始短名保持不变，继续用于免打扰匹配与打开来源）；`notify:apps` 改为返回 `{ id, label }[]` |
| `src/preload/index.ts` | `NotifyItem.appLabel`；`notifyApps()` 返回 `{ id, label }[]` |
| `src/renderer/src/App.tsx` | 通知页与收起态横幅显示 `appLabel`；新增 `useStepWheel()`：列表滚轮一次一项（待办页、日程当日安排、通知页、置物架列表）；置物架横条滚轮与两侧箭头一次一个图标；重复浮层「结束」改「结束日期」并加说明文案 |
| `src/renderer/src/settings/SettingsApp.tsx` | 免打扰列表显示可读应用名；副标题改为状态说明（「通知会进岛」/「已免打扰：不进岛」），卡片顶部说明改为一句话讲清作用 |
| `src/renderer/src/styles.css` | 压紧重复浮层里的结束日期日历（格高 / 间距 / 头部内边距），保证完整落在窗口内；新增说明文案样式 |
| `scripts/e2e-notify-filter.mjs` | 适配 `notify:apps` 新结构，断言可读名映射 |
| `scripts/e2e-preview-feedback.mjs`（新建） | e2e：重复日历不溢出、待办列表滚轮一格、置物架横滚一格、通知列表滚轮一格 |
| `docs/facts/功能清单.md`、`docs/facts/用户角色与用户故事.md`、`docs/状态.md` | 同步行为与状态 |

不改：重复/免打扰/批量移除的数据结构与判定逻辑；不改通知库读取；不改时间选择面板（已有一次一格）；不改置物架拖拽与批量移除交互。

## 三、预期行为

1. **结束日期日历完整**：待办页 →「重复」→ 选任一重复规则 → 点「结束日期」→ 月历全部行（含月末最后一行）都在岛窗口内可见，不靠滚动；「结束」行文案改为「结束日期」，悬停说明「最后一次重复的日期（含当天）；不限则一直重复」。
2. **语义说明**：重复浮层里加一行小字「到那天出现在今天列表；设了时间才会到点提醒」。
3. **列表滚动**：待办列表、日程当日安排、通知列表、置物架列表的滚轮，每滚一格前进「一行高度 + 行间距」，不再按系统 delta 一次跳多行；置物架大图标横条每格前进「一个格子 + 间距」，到两端仍循环；两侧箭头同样按一格滚动。
4. **通知应用名**：通知页、横幅、设置免打扰列表显示可读名（如「微信」「Windows 安全中心」「截图工具」「灵动岛」）；无法识别的 GUID / `exe` 显示「未知应用」；原始 id 只用于匹配，不再直接展示。
5. **免打扰说明**：卡片顶部说明「打开开关后，该应用的通知不再进岛；系统通知中心不受影响」；每行副标题为「通知会进岛」或「已免打扰：不进岛」。
6. **边界**：`notifyApps` 仍包含已配置但当前没有通知的应用；按显示名排序；同一原始 id 只出现一次。

## 四、必要依赖

无新增依赖。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 重复浮层结束日期日历下沿不超过窗口（探针量 `getBoundingClientRect().bottom <= innerHeight`） |
| A3 | 待办 / 通知 / 日程当日列表滚轮一格≈一行（派发 `deltaY=100` 只前进一行） |
| A4 | 置物架横条滚轮一格≈一个格子宽度，箭头同样一格；两端循环保持 |
| A5 | `friendlyAppName` 对已知映射、UWP 包名、exe 路径、GUID 的处理符合第三节第 4 条 |
| A6 | 设置免打扰卡片显示可读名与状态副标题，开关仍写原始 id |
| A7 | `e2e-preview-feedback`、`e2e-notify-filter` 通过；`e2e-repeat-schedule`、`e2e-time-picker-wheel`、`e2e-shelf-batch`、`e2e-shelf-missing` 回归通过 |

## 六、不做什么

- 不改成文件夹分组（IDEA-09 仍为候选）。
- 不解析通知内容/关键词。
- 不重做通知页布局，只改应用名与免打扰说明。
- 不顺手改其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/e2e-preview-feedback.mjs` | `E2E PREVIEW-FEEDBACK PASS`（P1–P4）[实测]：结束日期浮层下沿 229.2 / 窗口高 233，最后一行「30」完整可见；待办列表滚轮一次 46.7（行高 38 + 行距），第二次步长一致；置物架横条滚轮与箭头都走 92（格宽 84 + 间距 8）；设置免打扰列表显示「Windows 安全中心 / 截图工具 / 未知应用」，副标题为「已免打扰：通知不进岛」，卡片说明含「系统通知中心不受影响」 |
| `node scripts/e2e-notify-filter.mjs` | `E2E NOTIFY-FILTER PASS`（N1/N1b–N4）[实测]：`notify:apps` 返回 `{id,label}` 且按可读名排序，SecurityCenter / ScreenSketch / GUID 的映射与兜底正确 |
| `node scripts/e2e-repeat-schedule.mjs` | PASS（R1–R7）[实测] |
| `node scripts/e2e-time-picker-wheel.mjs` | PASS（W1–W4）[实测] |
| `node scripts/e2e-shelf-batch.mjs` | PASS（B1–B9）[实测] |
| `node scripts/e2e-shelf-missing.mjs` | PASS（A1–A8）[实测] |
| `node scripts/e2e-shelf-view-pref.mjs` | PASS（A1–A6）[实测] |
| `node scripts/e2e-settings-shell.mjs` | 首跑 58 过 / 1 败（窗口关闭时序 flake），重跑 **60 过 / 0 败** [实测] |
| `node scripts/e2e-notify-clear.mjs` | PASS（7 过 / 0 败）[实测] |

**未验证的范围**：
- 真实鼠标滚轮 / 触控板惯性（e2e 派发 `WheelEvent`）；不同 DPI 下「一格」的观感。
- 通知页真实通知内容下的可读名覆盖度（映射表只列了实测见过的；没命中的保留清洗后的原名或「未知应用」）。
- 安装版：未重新打包（仍 0.6.10）。
- 结束日期月历在 16px 格高下的点选手感（只验证了几何不越界）。

**代码提交**：功能提交 = **`de3f797`**（分支 `fix-preview-feedback`）；其后仅文档改动。

**后续修订（2026-11-30，第二轮预览反馈）**：①重复浮层的说明小字（本节预期行为第 2 条）已按用户要求删除，见 `SPEC-preview-feedback-2`；结束日期整行改为按钮。②通知的应用名可读（`appLabel`）保留；但设置里的逐应用免打扰列表已整体改为全局开关，P4 的按应用断言随之替换。③置物架容器补了隐藏原生滚动条。

**未验证的范围（补注）**：结束日期月历的几何验证同 `SPEC-preview-feedback-2` 自检记录。

## 八、验收记录（2026-11-30）

**验收方**：独立验收会话（fresh context，未参与实现）。**对象提交**：`4669936`。**完整报告**：`.tmp/独立验收-0.6.11.md`。

| 编号 | 结果 | 证据 |
|---|---|---|
| A1 | ✅ | typecheck/build EXIT=0 [实测] |
| A2 | ✅ | P1：`calBottom 228.23 <= innerH 233`，末行「30」可见 [实测] |
| A3 | ✅ | P2：46.67，二次仍 46.67 [实测] |
| A4 | ✅ | P3：滚轮/箭头均 92；连续右箭头 `[92,184,289.33,0]` [实测] |
| A5 | ⚠️ | `friendlyAppName` 代码核对符合（映射表/UWP 去哈希/exe 取文件名/GUID→未知应用）；第二轮后 e2e 不再直接断言该函数，无运行时复测 [实测·代码] |
| A6 | 已被取代 | 改全局开关，逐应用列表已删；`appLabel` 仍用于通知页/横幅显示 |
| A7 | ✅ | `e2e-preview-feedback`、`e2e-notify-filter` PASS；四条回归 PASS [实测] |

**统计：6 ✅ / 1 ⚠️（A5 仅代码核对）/ A6 已被取代。结论：通过（A5 残留覆盖缺口）。**
