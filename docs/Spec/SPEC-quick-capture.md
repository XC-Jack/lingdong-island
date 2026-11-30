# SPEC：全局快速记一条

- 建立日期：2026-11-30
- 任务分支：`quick-capture`（基线 `repeat-schedule` = `main` + 日程重复）
- 代码提交：`ccd3ed1`
- 来源：`docs/功能候选池.md` IDEA-06，用户 2026-11-30 选定「这些直接全部一起做」。

## 一、目标

在任何界面按一个全局快捷键，弹出一个极简输入框（不展开岛），回车把内容存为**今天的日程**，Esc 取消并收起。适合临时想到一件事、不想先展开岛再找待办页。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/shared/types.ts` | `ShortcutKey` 加 `quick`；`SHORTCUT_PAGES` 加「快速记一条」（`page: -1` 哨兵值、默认 `Control+Alt+Space`）；`ShortcutPageDef` 加可选 `hint` |
| `src/main/quickCaptureWindow.ts`（新建） | 单例无边框小窗：居中于鼠标所在屏幕、失焦自动隐藏；`quick:save` 存为今天日程并通知岛刷新；`quick:hide` 供 Esc 用 |
| `src/main/scheduleStore.ts` | 抽出 `addScheduleItem()` 供快速记一条与 `schedule:add` 共用 |
| `src/main/index.ts` | 快捷键 `quick` 走 `openQuickCapture()` 而不是展开岛；`page < 0` 视为始终启用；启动时初始化快速记一条窗口的 IPC |
| `src/preload/index.ts` / `index.d.ts` | 暴露 `quickCaptureOpen` / `quickCaptureSave` / `quickCaptureHide` / `onQuickCaptureReset` |
| `src/renderer/quick.html`、`src/renderer/src/quick/*`（新建） | 极简输入框页面与样式 |
| `electron.vite.config.ts` | 渲染层新增 `quick` 入口 |
| `src/renderer/src/settings/SettingsApp.tsx` | 快捷键分区显示「快速记一条」一行（与组件快捷键同一套录制/清除逻辑），提示文案用 `def.hint` |
| `scripts/e2e-quick-capture.mjs`（新建） | e2e：打开小窗、回车保存、Esc 取消、设置页显示 |
| `docs/facts/功能清单.md`、`docs/facts/用户角色与用户故事.md`、`docs/功能候选池.md`、`docs/状态.md` | 同步事实与状态 |

不改：不新增托盘菜单项；不做快速记到待办/选日期的切换；不改岛内已有输入框；不改快捷键录制组件的实现。

## 三、预期行为

1. **呼出**：按默认组合键 `Ctrl + Alt + Space`（可在设置 → 快捷键修改或清除），在鼠标所在屏幕中央偏上弹出无边框输入框，输入框自动聚焦。岛不展开、不改变展开状态。
2. **保存**：回车且内容非空 → 存为**今天的日程**（无时间），小窗收起；岛的待办页/日程页/收起态统计随后刷新（复用导入完成后的刷新通道）。
3. **取消**：Esc、点击小窗以外（失焦）→ 收起，不保存。
4. **空内容**：回车不保存、不收起（继续等输入）。
5. **重复呼出**：小窗已开着时再按快捷键 → 聚焦并清空输入框。
6. **快捷键管理**：设置 → 快捷键出现「快速记一条」一行，默认显示 `Ctrl + Alt + Space`；可改键、可清除；与其它组件快捷键查重。页面管理关闭组件不影响它（`page: -1` 视为始终启用）。
7. **被占用**：组合键被其它程序占用时注册失败只写日志，不影响应用启动；用户可在设置里换一个。
8. **退出**：应用退出时窗口随进程销毁，快捷键由现有 `globalShortcut.unregisterAll()` 注销。

## 四、必要依赖

无新增依赖。复用 Electron `BrowserWindow` / `globalShortcut`、现有快捷键偏好与录制 UI、`schedule:add` 的落盘逻辑。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 呼出后出现独立小窗，输入框聚焦；岛保持原展开/收起状态 |
| A3 | 输入文字回车 → `schedule.json` 新增一条今天的日程（无时间），小窗收起 |
| A4 | Esc / 失焦 → 收起且不写数据；空内容回车不保存 |
| A5 | 设置 → 快捷键有「快速记一条」，默认 `Ctrl + Alt + Space`，可修改/清除 |
| A6 | 重复呼出会清空上次输入 |
| A7 | `node scripts/e2e-quick-capture.mjs` 通过；`e2e-settings-shell` 回归通过 |

## 六、不做什么

- 不做托盘菜单入口、不做快速记到待办/指定日期。
- 不做小窗内的富文本、分类、时间选择。
- 不改岛内待办页的添加行。
- 不顺手改其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/e2e-quick-capture.mjs` | `E2E QUICK-CAPTURE PASS`（Q1–Q5）[实测]：小窗呼出并聚焦、岛不展开；回车存为今天无时间日程并收起；再次呼出清空、Esc 不写数据；空内容不保存不收起；设置页显示「快速记一条 / Ctrl + Alt + Space」 |
| `node scripts/e2e-settings-shell.mjs` | PASS（60 过 / 0 败）[实测] |

**未验证的范围**：
- **真实全局快捷键按下**：e2e 通过 IPC `quick:open` 打开小窗，没有用系统级按键模拟触发 `globalShortcut`；注册失败/被占用时的日志也未实机制造。
- 小窗在真实多显示器 / 非 100% 缩放下的位置与观感（按鼠标所在屏幕居中，未逐屏实拍）。
- 安装版：未打包、未安装（仍 0.6.10）。
- 改键/清除后再次按键的实际效果（设置页显示的是同一份 `shortcuts` 偏好，录制逻辑与既有组件共用）。

## 八、验收记录（2026-11-30）

**验收方**：独立验收会话（fresh context，未参与实现）。**对象提交**：`4669936`。**完整报告**：`.tmp/独立验收-0.6.11.md`。

| 编号 | 结果 | 证据 |
|---|---|---|
| A1 | ✅ | typecheck/build EXIT=0 [实测] |
| A2 | ✅ | `e2e-quick-capture` Q1 [实测] |
| A3 | ✅ | Q2；`quick:save` → `addScheduleItem(t,null,null)` [实测] |
| A4 | ✅ | Q3/Q4；空串主进程返回 false [实测] |
| A5 | ✅ | Q5；`SHORTCUT_PAGES` 含 `Control+Alt+Space`、`page:-1` [实测] |
| A6 | ✅ | Q3；`quick:reset` 清空 [实测] |
| A7 | ✅ | `e2e-quick-capture` PASS；`e2e-settings-shell` 60/0 [实测] |

**统计：7/7 ✅。结论：通过。** 未覆盖：真实全局快捷键实机按下、被占用场景、多显示器下小窗位置。
