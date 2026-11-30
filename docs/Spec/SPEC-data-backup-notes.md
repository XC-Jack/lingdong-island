# SPEC：数据备份补上「随手记」

- 建立日期：2026-11-30
- 任务分支：`data-backup-notes`（基线 `main` `d443f4d`）
- 代码提交：`7cd8a16`（自检针对该提交；其后仅文档改动）
- 来源：`docs/功能候选池.md` 的 IDEA-01（`[AI 建议]`），用户 2026-11-30 选定。依据：`docs/facts/数据规则.md` 记录导出/导入只含待办与日程，随手记 `notes.json` 不在其中，换机或重装会丢。

## 一、目标

让「常规 → 数据备份」的导出 / 导入覆盖**随手记**，把现有备份从「待办 + 日程」补成「待办 + 日程 + 便签」，使用户换机器 / 重装后便签也能随备份带回来。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/main/exportStore.ts` | 备份格式升 `version: 2`，payload 增加 `notes`（读 `notes.json` 的 `notes` 数组）；新增 e2e 隔离口 `ISLAND_EXPORT_PATH`（仅 e2e 设，跳过另存为对话框） |
| `src/main/noteStore.ts` | 导出 `MAX_NOTE_LEN`；新增 `mergeNotes(incoming)`：按 id / 正文去重后追加落盘，返回 `{list, added, skipped}` |
| `src/main/importStore.ts` | 接受 `version 1` 与 `version 2`；`v1` 的 `notes` 按空数组；新增便签规范化与 `mergeNotes` 调用；`added` / `skipped` / 通知与文案加 `notes` |
| `src/preload/index.ts` | `ImportResult` 的 `added` / `skipped` 增加 `notes`（与主进程同步） |
| `src/renderer/src/settings/SettingsApp.tsx` | 导入结果文案加「便签 K 条」；默认计数对象补 `notes` |
| `src/renderer/src/App.tsx` | `NotePanel` 接受 `refreshTick` 并作为重拉依赖；导入后网格便签数同步刷新 |
| `scripts/e2e-import.mjs` | 覆盖 v2 导入便签、v1 兼容、便签去重、notes-only 备份、坏版本改为 3；收尾恢复 `notes.json` / `prefs.json`；便签页即时刷新 |
| `scripts/e2e-export.mjs` | 走新增的 `ISLAND_EXPORT_PATH` 隔离口落真实文件；E3 期望 `version === 2` 且 `notes` 与 store 一致 |
| `scripts/verify-export-payload.mjs` | 同构逻辑加 `notes`、版本改 2 |
| `docs/facts/数据规则.md`、`docs/facts/功能清单.md`、`docs/facts/用户角色与用户故事.md` | 同步「备份含便签」与 v2 格式 |
| `docs/功能候选池.md` | IDEA-01 状态改「已立项」→ 合并后「已做」 |
| `docs/状态.md` | 本轮一句话状态与自检/交付记录 |

不改：`todos.json` / `schedule.json` / `notes.json` 的落盘结构；置物架、通知、偏好、缓存仍不参与备份；导入仍**只合并不覆盖**。

## 三、预期行为

1. **导出（v2）**：设置「数据备份 → 导出…」写出
   `{app:'lingdong-island', version:2, exportedAt, todos:[...], schedule:[...], notes:[...]}`。
   `notes` 取自 `notes.json` 的 `notes` 数组（文件缺失 / 坏 JSON 按空数组）。默认文件名、默认目录、另存为对话框均不变。
2. **导入版本兼容**：
   - `version === 2`：读取 `todos` / `schedule` / `notes`，缺哪个按空数组；
   - `version === 1`：读取 `todos` / `schedule`，`notes` 按空数组（旧备份照常可导入）；
   - 其他版本：整份拒绝，提示 `备份版本不支持（X），本版只认 version 1 / 2`。
3. **文件级校验（不变的部分）**：能解析为 JSON 对象、`app === 'lingdong-island'`；`todos` / `schedule` / `notes` **至少一个是数组**，全缺则整份拒绝。
4. **便签条目规范化（坏条目丢弃该条）**：`text` 必须是非空字符串，trim 后按 `MAX_NOTE_LEN`（2000）截断；`id` 缺失或非字符串则生成新 id；`createdAt` 非数字取当前时间；`pinned` 转布尔（缺失按 `false`）。
5. **便签合并去重（只合并不覆盖）**：同 `id` 或同正文（`text`）任一命中即跳过，其余追加到本机便签末尾。合并必须走 `noteStore.mergeNotes()`，不直接写文件。
6. **结果反馈**：
   - 返回 `added` / `skipped` 均含 `{todos, schedule, notes}`；
   - 设置窗口行内：`已导入待办 N 条、日程 M 条、便签 K 条（跳过重复 X 条）`；
   - 三者新增都为 0 时：`没有新数据可导入（X 条已存在，已跳过）`；
   - 系统通知内容同步；
   - 导出的结果提示不变（`已导出到 <路径>`）。
7. **岛内即时刷新**：导入成功后仍广播 `data:imported`；已挂载的便签页与待办/日程页一样重拉列表（`refreshTick`），组件网格上的便签条数同步更新，不重挂组件、不丢正在编辑的草稿。
8. **取消 / 失败**：与现状一致，无副作用、不改数据、给中文原因。

## 四、必要依赖

无新增依赖。复用 Electron `dialog` / `Notification` / `ipcMain` 与 Node `fs`。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 导出 payload 为 `version: 2`，含 `notes` 数组且内容与 `notes.json` 一致；`todos` / `schedule` 行为不变（`scripts/verify-export-payload.mjs` 通过） |
| A3 | v2 备份（含待办、日程、便签）导入后三者条数与内容正确；`added.notes` / `skipped.notes` 正确 |
| A4 | 同一份 v2 备份重复导入：`added` 全 0、`skipped` 等于上次 added（幂等） |
| A5 | v1 旧备份仍可导入（待办、日程正常，便签不受影响）；`version:3` 与「三个数组都缺」被整份拒绝且数据零改动 |
| A6 | 便签规范化：空白正文丢弃、正文 trim、`pinned` 转布尔、`createdAt` 非数字取当前、超长截断到 2000 |
| A7 | 便签去重：同 id 跳过；id 不同但正文相同跳过；仅正文不同才新增 |
| A8 | 停在便签页时导入 v2 备份，便签墙当场出现新条目，无需重启 / 重开面板；网格便签条数同步 |
| A9 | `node scripts/e2e-import.mjs`、`node scripts/e2e-export.mjs`、`node scripts/verify-export-payload.mjs` 通过（e2e 受环境影响的既有失败需在自检记录中注明基线对照） |

## 六、不做什么

- 不做「替换 / 覆盖」模式，导入仍只合并。
- 不把置物架、通知、偏好、歌词缓存、图标缓存纳入备份。
- 不改 `notes.json` 的落盘结构，不新增数据文件。
- 不做导出格式的版本降级开关（不提供「导出 v1」选项）。
- 不改便签的排序、编辑、置顶等既有交互。
- 不顺手改与本次无关的其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web 两段均无报错）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/verify-export-payload.mjs` | `VERIFY EXPORT PAYLOAD PASS`：六键齐全、三类条目与 store 一致、`exportedAt` 带本地时区 [实测] |
| `node scripts/e2e-import.mjs` | **46 过 / 0 败** [实测]。覆盖 A3–A8 与 v1 兼容（I7） |
| `node scripts/e2e-export.mjs` | `E2E EXPORT PASS`：走 `ISLAND_EXPORT_PATH` 落真实文件，E3 断言 `version:2` 且 `todos` / `schedule` / `notes` 与 store 逐一一致 [实测] |
| `node scripts/e2e-notes.mjs` | `E2E NOTES: PASS（85 过）` [实测] |
| `node scripts/e2e-settings-shell.mjs` | `E2E SETTINGS-SHELL: PASS（60 过 / 0 败）` [实测] |

**过程中出现并已处理的测试环境问题 [实测]**：`e2e-import` 首跑 I5b（便签页即时刷新）失败，原因不是产品代码——共用隔离库 `.tmp/e2e-userdata` 里 `prefs.json` 的 `pagesCustom.pages` 被先前 `e2e-notes` 的 N12c 用例关掉了便签页（只剩 0–4），页面上根本没有 `data-page="5"` 的组件卡。修法是让 `e2e-import` 起应用前备份并移除 `prefs.json`（用完恢复），保证默认六页；重跑 46/0。产品侧 `NotePanel` 的 `refreshTick` 逻辑本身未改。

**未验证的范围**：
- 真人点击原生「另存为 / 打开」对话框的观感与路径选择（对话框本身无法脚本化；已用 `ISLAND_EXPORT_PATH` / `ISLAND_IMPORT_PATH` 验证其后的真实链路）。
- 安装版：本轮未打包、未安装，安装版仍是 0.6.10。
- 设置窗口里新文案的视觉排版只用 `e2e-settings-shell` 覆盖了结构，未逐字人工核对。
