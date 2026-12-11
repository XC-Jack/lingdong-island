# SPEC：死代码清理

> 用户原话：「删掉一半的代码，还不能破坏全部东西」。经确认，目标是**清理死代码**，不砍功能、不按行数硬删。

## 一、目标

清掉仓库里**确实没有任何引用**的导出与样式规则，让代码量和阅读负担小一点，同时保证产品行为、界面和测试覆盖不变。

## 二、修改范围

### 2.1 五个未使用导出（全仓 grep 无引用，含 `scripts/`、`docs/`）

| 文件 | 符号 | 说明 |
|---|---|---|
| `src/main/localFileProtocol.ts` | `localFileScheme()` | 注释称「供自检/日志用」，实际无调用方 |
| `src/main/notifyIconStore.ts` | `isAppIconSettled()` | 注释称「调用方据此决定要不要再排队」，调用方已不存在 |
| `src/main/petWindow.ts` | `isPetOpen()` | 注释称「e2e 与主进程内部判断用」，实际两处都没有调用 |
| `src/main/settingsWindow.ts` | `isSettingsOpen()` | 同上 |
| `src/renderer/src/pet/skinPhoto.tsx` | `ACTION_DURATION_MS` | 已由 `actionDurationMs(action)` 取代；`SPEC-deskpet-action` 明确写了「不共用该常量」 |

### 2.2 九段无人使用的 CSS 规则

在 `src/` 的 `.ts/.tsx/.html` 里按整词搜索为零（已排除动态拼接：`island-anim-${…}`、`page-${…}`、`c${…}`、`swr-lv-${…}`、`swr-level-${…}` 均仍在用）。

- `src/renderer/src/styles.css`：`.collapsed-battery`、`.collapsed-label`、`.collapsed-spacer`、`.todo-count-label`、`.shelf-error`、`.shelf-actions`、`.pm-close`（含 `:hover`）
- `src/renderer/src/settings/settings.css`：`.pet-set-soon`、`.clean-badge`

## 三、预期行为

- 产品功能、界面、DOM 结构、IPC 接口全部不变。
- 删除的只是没人调用的函数和没人匹配的选择器，不涉及任何运行路径。

## 四、必要依赖

无新增依赖，不引入扫描工具到 `package.json`。

## 五、验收条件

1. 五个符号删除后，全仓（排除 `node_modules/out/.git/.backups/release`）搜索不到残留引用。
2. 九段 CSS 规则删除后，对应类名在源码中仍为零引用。
3. `npm run typecheck`、`npm run build` 均 EXIT=0。
4. 至少跑一个受影响的 e2e（`e2e-settings-shell`）通过；其余按影响面判断。
5. 界面抽查：设置页与岛的外观无可见变化。

## 六、不做什么

- 不按行数硬删、不砍功能、不做「删一半」。
- 不重构 `App.tsx` 等大文件（另开 SPEC）。
- 不删 `scripts/` 下的 e2e 脚本（全部在文档中有引用，属回归覆盖）。
- 不删 `updateOpenPage`：`SPEC-update-download-control` 明确记录「接口保留未删」。
- 不删 `--island-hi`、`--line-2`、`--line-3` 三个 CSS 变量：`docs/facts/版本历史.md`、`docs/facts/视觉设计规范.md` 有对应记录，删除会让文档失真。
- 不动 `.tmp*` 等本地临时文件（不属于源码，清理需另行授权）。

## 七、自检记录（2026-12-11，分支 `dead-code-cleanup`）

| 检查 | 命令 | 结果 |
|---|---|---|
| 五个符号无残留 | `grep -rn "localFileScheme\|isAppIconSettled\|isPetOpen\|isSettingsOpen\|ACTION_DURATION_MS" src scripts` | 无输出 |
| 九个类名无残留 | `grep -rn "collapsed-battery\|…\|clean-badge" src --include='*.css'` | 无输出 |
| 类型检查 | `npm run typecheck` | EXIT=0（`.tmp/tc.log`） |
| 构建 | `npm run build` | EXIT=0（`.tmp/build.log`） |
| 设置页回归 | `node scripts/e2e-settings-shell.mjs` | EXIT=0，PASS 60/0（`.tmp/e2e-settings.log`） |

- 改动量：7 个文件，删除 91 行，新增 0 行（`git diff --stat`）。
- 未验证：其余 e2e 未跑——删除项均无运行路径调用；界面人工观感未看——被删选择器在源码中无任何元素匹配。
- 扫描探针（`.tmp/scan-dead.mjs`、`scan-api.mjs`、`scan-css.mjs`、`scan-events.mjs`）为一次性文件，未进提交。

## 八、验收记录

待独立验收（按工程规则第三部分第 5 条随批次进行）。
