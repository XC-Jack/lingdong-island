# SPEC：预览反馈第三轮（通知卡瘦身 / 音乐设置合并 / 置物架右切死点）

- 建立日期：2026-11-30
- 任务分支：`fix-preview-feedback`（基线 `shelf-folders`，叠在四功能栈最上面）
- 来源：用户 2026-11-30 第三次预览反馈（两张截图）。

## 一、目标

1. 设置里的通知卡解释太多：「不用解释这么清楚，就直接一个通知就行了」。
2. 设置里「网易云后台控制」「点词第二下打开桌面歌词」「收起胶囊显示歌词」三张卡太碎，「可以合成一个模块」。
3. 置物架大图标视图连续点右箭头，会有一次点了不切下一个：最后一格只差十几像素到顶，那一步看起来像没动。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/renderer/src/settings/SettingsApp.tsx` | 通知卡删掉说明段落与行副标题，只留「通知进岛」一行开关；把网易云后台控制三档与两个歌词开关并入同一张「音乐」卡 |
| `src/renderer/src/App.tsx` | 置物架箭头 `scrollBy()` 改为瞬时滚动；按一格走完离顶不足半格时直接滚到顶，下一次点击再循环，消除十几像素的「死点」 |
| `scripts/e2e-notify-filter.mjs` | N2 改断言：无解释段落、无副标题，仍只有一个「通知进岛」开关 |
| `scripts/e2e-preview-feedback.mjs` | P3 增加连续点右箭头断言（每次前进、第三次到顶、第四次循环回 0）；P4 去掉解释断言；新增 P6 音乐卡合并断言 |
| `docs/facts/功能清单.md`、`docs/状态.md`、`docs/Spec/SPEC-preview-feedback-2.md` | 同步行为与状态 |

不改：通知总开关的 `notifyInIsland` 偏好与主进程过滤逻辑；置物架滚轮/拖拽/批量移除；音乐设置各档位与开关的写入逻辑。

## 三、预期行为

1. **通知卡**：设置 → 常规 → 通知卡只有一行「通知进岛」+ 开关，没有说明段落、没有「开：通知会进岛 / 关：通知不进岛」副标题。开关行为不变。
2. **音乐卡**：同一张卡片标题「音乐」，内含网易云后台控制三档（自动 / 半自动 / 关闭）与两个开关（点「词」第二下打开桌面歌词、收起胶囊显示歌词）；各控件行为与写入的偏好字段不变。
3. **置物架箭头**：每次点右箭头按「一格宽 + 间距」瞬时前进；当这一格走完离最右端不足半格时，本下直接滚到最右端（让最后一个图标完整露出），再点一下循环回开头；左箭头对称。任何一次点击都不能停在原地。

## 四、必要依赖

无新增依赖。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 通知卡 `[data-notify-in-island]` 恰 1 个；`.set-note` / `.set-hint` 在该卡内为 null |
| A3 | `[data-cdp-mode]` 三个档位与两个歌词开关属于同一张 `.set-card`，卡头为「音乐」 |
| A4 | 连续点右箭头：位置依次约 `step`、`2*step`、`max`、`0`；相邻两次位置差 > 1 |
| A5 | `e2e-notify-filter`、`e2e-preview-feedback` 通过；`e2e-repeat-schedule`、`e2e-time-picker-wheel`、`e2e-shelf-batch`、`e2e-shelf-missing`、`e2e-shelf-view-pref`、`e2e-settings-shell`、`e2e-notify-clear` 回归通过 |

## 六、不做什么

- 不恢复按应用免打扰。
- 不删除音乐设置的任何档位或开关，只调整分组。
- 不改箭头循环方向与滚轮一次一格的逻辑。
- 不顺手改其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/e2e-notify-filter.mjs` | `E2E NOTIFY-FILTER PASS`（N1–N4）[实测]：卡片 `title:null note:null label:"通知进岛" hint:null` |
| `node scripts/e2e-preview-feedback.mjs` | `E2E PREVIEW-FEEDBACK PASS`（P1–P6）[实测]：连续点右箭头 `[92, 184, 289.33, 0]`；音乐卡 `{head:"音乐", cards:1, modes:3, rows:["点「词」第二下打开桌面歌词","收起胶囊显示歌词"]}` |
| `node scripts/e2e-repeat-schedule.mjs` | PASS（R1–R7）[实测] |
| `node scripts/e2e-time-picker-wheel.mjs` | PASS（W1–W4）[实测] |
| `node scripts/e2e-shelf-batch.mjs` | PASS（B1–B9）[实测] |
| `node scripts/e2e-shelf-missing.mjs` | PASS（A1–A8）[实测] |
| `node scripts/e2e-shelf-view-pref.mjs` | PASS（A1–A6）[实测] |
| `node scripts/e2e-settings-shell.mjs` | PASS（60 过 / 0 败）[实测] |
| `node scripts/e2e-notify-clear.mjs` | PASS（7 过 / 0 败）[实测] |

**未验证的范围**：
- 真实鼠标连点箭头的手感（e2e 用脚本 click，间隔 60ms）；不同图标数量下最后一格的对齐观感。
- 音乐卡合并后的高度/滚动观感（设置页整体加长，需真实窗口看）。
- 安装版：未重新打包（仍 0.6.10）。

**代码提交**：功能提交 = **`a27b0b1`**（分支 `fix-preview-feedback`）；其后仅文档改动。

**后续修订（2026-11-30，第四轮预览反馈）**：通知开关已从单独一张卡收进常规主卡（与开机自启/数据备份等同卡），见 `SPEC-preview-feedback-4`；开关行为与文案不变。

## 八、验收记录（2026-11-30）

**验收方**：独立验收会话（fresh context，未参与实现）。**对象提交**：`4669936`。**完整报告**：`.tmp/独立验收-0.6.11.md`。

| 编号 | 结果 | 证据 |
|---|---|---|
| A1 | ✅ | typecheck/build EXIT=0 [实测] |
| A2 | ✅ | N2/P4：`note:null`、`hint:null`、开关 1 个 [实测] |
| A3 | ✅ | P6：`{head:"音乐",cards:1,modes:3,rows:[…]}` [实测] |
| A4 | ✅ | P3c：`[92,184,289.33,0]` [实测] |
| A5 | ✅ | 9 个 e2e 全 PASS [实测] |

**统计：5/5 ✅。结论：通过。** 未覆盖：真实连点手感、合并后设置页高度观感。
