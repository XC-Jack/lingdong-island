# SPEC：待办「清除已完成」

- 建立日期：2026-11-30
- 任务分支：`clear-completed-todos`（基线 `main` `7482c8b`）
- 代码提交：`2fdb412`；预览补修：`195287c`（`.todo-input` 加 `min-width: 0`）
- 来源：`docs/功能候选池.md` 的 IDEA-03（`[AI 建议]`），用户 2026-11-30 选定。现状：完成的待办一直留在列表里，没有清除 / 归档入口。

## 一、目标

给待办列表加一个「清除已完成」入口：一键删掉 `todos.json` 里所有 `done: true` 的条目，减少列表噪音；操作有二次确认，**只清待办，不动今天的日程**。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/main/todoStore.ts` | 新增 IPC `todos:clear-done`：删除所有 `done` 待办并落盘，返回最新全量列表 |
| `src/preload/index.ts` | 暴露 `todosClearDone(): Promise<Todo[]>` |
| `src/renderer/src/App.tsx` | `TodoPanel` 底部新增「清除已完成 N 条」按钮（N=0 不显示）；两段式确认；清完更新列表 |
| `src/renderer/src/styles.css` | 新增按钮样式（低调文字按钮 + 确认态警示红）；`.todo-input` 补 `min-width: 0`（预览反馈：切页变窄瞬间加号被顶出边界） |
| `scripts/e2e-clear-done.mjs`（新建） | e2e：按钮显隐、二次确认、取消、只清待办不动日程、清完列表/统计正确 |
| `docs/facts/功能清单.md`、`docs/facts/数据规则.md` | 记录待办支持清除已完成 |
| `docs/facts/用户角色与用户故事.md` | US-033（待办页）现状补一条 |
| `docs/功能候选池.md` | IDEA-03 状态改「已立项」→ 合并后「已做」 |
| `docs/状态.md` | 本轮记录 |

不改：`schedule.json` / 日程页；不做归档、撤销或回收站；不改待办的勾选、删除、改名交互。

## 三、预期行为

1. **入口与显隐**：待办页列表下方、进度条上方，只在「已完成待办数 > 0」时显示按钮，文案 `清除已完成 N 条`（N 为本机 `todos.json` 中 `done` 的条数）。没有已完成待办时按钮不出现（不占位）。
2. **二次确认**：第一次点按钮进入确认态，按钮变红底、文案 `确认清除？`，数据不变；此时点页面其它地方（按钮失焦）取消确认、恢复原文案。
3. **执行清除**：确认态下再点一次，调用 `todos:clear-done`：
   - 删除 **全部** `done: true` 的待办，未完成待办保留；
   - **日程一律不动**（包括今天已完成的日程）；
   - 返回并渲染最新待办列表；按钮因已完成数归零而消失；
   - 头部完成度 `n/m`、进度条、收起态数字按新列表重算。
4. **失败 / 边界**：没有已完成待办时 IPC 也安全（删 0 条、返回原列表）；写盘失败沿用 store 既有「不抛给界面」约定。
5. **入口一致性**：仅待办页；日程页、日历页不出现该按钮。
6. **添加行不溢出（2026-11-30 预览反馈补修）**：`.todo-input` 允许收缩（`min-width: 0`），岛在切页尺寸动画中间短暂变窄时，输入框让位给日期 / 时钟 / 加号，右侧按钮不再被裁出窗口；稳定尺寸下视觉不变。

## 四、必要依赖

无新增依赖。复用既有 `ipcMain.handle` / `ipcRenderer.invoke` 与 React state 模式。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 有已完成待办时，列表下方显示「清除已完成 N 条」；N=0 时按钮不存在 |
| A3 | 第一次点击只进入确认态（文案「确认清除？」），`todos.json` 不变 |
| A4 | 确认态下点别处失焦，确认取消、文案恢复、数据仍不变 |
| A5 | 确认态再次点击后：所有已完成待办从 `todos.json` 删除，未完成待办保留；`schedule.json` 逐字节不变 |
| A6 | 清除后待办页列表、头部 `n/m`、进度条、收起态数字与新数据一致；按钮消失 |
| A7 | `node scripts/e2e-clear-done.mjs` 通过；受影响的 `e2e-todo-today`、`e2e-import` 回归通过 |

## 六、不做什么

- 不做归档 / 回收站 / 撤销（删了就是删了，靠二次确认防误触）。
- 不清除日程（包括今天已完成的日程）——日程属于 `scheduleStore`，本入口只处理 `todos.json`。
- 不做多选、按日期清除、自动清理。
- 不加快捷键。
- 不顺手改与本次无关的其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/e2e-clear-done.mjs` | `E2E CLEAR-DONE PASS`，B1–B5 全过：按钮文案/显隐、二次确认、失焦取消、只删已完成待办、`schedule.json` 逐字节不变、清完后完成度 `1/4` 且已完成日程保留 [实测] |
| `node scripts/e2e-todo-today.mjs` | `E2E TODO-TODAY PASS`（A1–A10）[实测]。首跑 A6 失败，原因是共用隔离库 `prefs.json` 的 `pagesCustom.pages` 被其它 e2e 改成 `[2,3,4,0,1]`，脚本按圆点下标切页时错位；备份并移除 `prefs.json` 后用默认页面顺序重跑通过，与本次改动无关 |
| `node scripts/e2e-import.mjs` | 46 过 / 0 败 [实测]（确认 `todos:clear-done` 没有影响导入合并路径） |

**测试方法说明 [实测]**：`e2e-clear-done` 的 B3（失焦取消）最终用派发 `focusout` 验证 React 的 `onBlur` 处理。原因有两条：①`element.click()` 不会给按钮焦点，脚本里先显式 `focus()`；②CDP 下窗口不一定持有 OS 焦点，Chrome 对「页面未聚焦时的程序化 focus()」不派发 blur/focusout。真实用户点击时窗口有焦点，`onBlur` 正常触发。

**未验证的范围**：
- 真人用鼠标点一次按钮、再点别处观察确认态取消（e2e 已验证同一 `onBlur` 处理路径）。
- 安装版：本轮未打包、未安装，安装版仍是 0.6.10。
- 多 DPI / 多显示器下新增按钮的观感。
