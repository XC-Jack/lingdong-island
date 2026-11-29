# SPEC：六个组件的全局快捷键

- 日期：2026-11-28
- 分支：`notes-quick-hotkey`
- 关联：SPEC-quick-notes-hotkey、SPEC-native-caret-shortcut-setting、SPEC-settings-shell

## 1. 目标

用户第二轮澄清：「我说的是整体的快捷键，快捷键可以给每个组件设置，单独弄一块是快捷键的，
六个组件都可以弄快捷，只是默认都没有设置，只有便签设置了。」

把上一轮「只有随手记一条可改」的模型升级为：

- 设置窗口新增独立的「快捷键」分区，列出六个组件：待办 / 置物架 / 通知 / 日程 / 音乐 / 随手记；
- 每个组件都可以设置自己的全局快捷键，按用户习惯来配；
- **默认只有随手记**为 `Ctrl+Alt+N`，其余五个默认「未设置」；
- 改完立即生效、重启保留；同一组合不能重复分配给两个组件。

## 2. 修改范围

- `src/shared/types.ts`
  - 新增 `ShortcutKey`、`ShortcutPageDef`、`SHORTCUT_PAGES`（六组件 → 页面索引 → 标签 →
    可选的默认组合键；目前只有 `notes` 有默认 `Control+Alt+N`）、`ShortcutMap`；
  - `SETTINGS_SECTIONS` 增加 `'shortcuts'`。
- `src/main/prefsStore.ts`
  - `PrefsShape.quickNoteShortcut?: string` 换成 `shortcuts?: ShortcutMap`；
  - `ShortcutMap` 的值允许 `string | null`：`null` = 用户明确不要快捷键（不回落默认）；
  - `normalizeAccelerator()` 导出（设置 IPC 也用同一套格式校验），`normalizeShortcuts()`
    只保留六个合法键并保留 `null`；`applyPatch` 对 `shortcuts` 做整表替换（空表 = 删字段）；
  - `load()` 兼容本轮分支里试过的单条字段：没有 `shortcuts` 但有 `quickNoteShortcut` 时
    迁移成 `{ notes: 旧值 }`，不主动写盘。
- `src/main/index.ts`
  - 注册表由单个 `activeQuickAccelerator` 换成 `Map<ShortcutKey, string>`；
  - `preferredShortcut()`：用户设置优先，否则组件默认；
  - 页面管理里关掉的组件不注册（`syncShortcuts()` 差量同步，页面重新打开自动恢复）；
  - `tryRegisterShortcut()` 仍是「先注册新组合、成功才注销旧组合」；
  - 新 IPC `island:set-shortcut(key, accelerator|null)`：校验组件键 → 格式 → 是否已被
    其它组件占用（`used` + `usedBy`）→ 系统能否注册（`occupied`）；成功才落盘；
    `null`/空串 = 清除并写成 `null`（不再回落默认）；
  - 快捷键触发时向渲染层发 `island:open-page`（页面索引），托盘/右键菜单「随手记…」走同一条路径。
- `src/preload/index.ts`
  - `PrefsShape.shortcuts?: ShortcutMap`；
  - `setShortcut(key, accelerator|null) → ShortcutResult`（含 `usedBy`、`inactive`）；
  - `onOpenPage(cb(page))` 取代 `onQuickCapture`。
- `src/renderer/src/App.tsx`
  - 收到 `island:open-page` 后展开并直达目标页；目标页在页面管理里被关闭时忽略；
  - 只有目标是随手记（第 6 页）时才把焦点送进输入框/编辑框。
- `src/renderer/src/settings/SettingsApp.tsx` + `settings.css`
  - 左导航新增「快捷键」分区（常规之后），六行组件；
  - 每行：键帽（未设置时显示「未设置」）+「修改/取消」+「清除」（六行一致，不强制保留默认）；
  - 录入态要求至少一个修饰键或 F1–F24，Esc 取消；成功/被占用/已被其它组件占用分别提示；
  - 常规分区不再保留「随手记快捷键」行。
- 文档：`docs/facts/功能清单.md`、`docs/facts/视觉设计规范.md`、`docs/facts/技术方案.md`、
  `docs/facts/数据规则.md`、`docs/状态.md`。

## 3. 预期行为

- 设置 → 快捷键：六个组件各一行；随手记显示 `Ctrl + Alt + N`，其余显示「未设置」。
- 给待办录入 `Ctrl+Alt+T`：立即注册，任何应用在前台时按下，岛展开并直达待办页。
- 同一组合再分配给置物架：被拦下，提示「这个组合已经分配给『待办』了」，待办的原快捷键不变。
- 点「清除」：该组件变成「未设置」，系统热键注销；**随手记也不会回默认**（用户 2026-11-28
  反馈「不要强制有快捷键」）。默认只在从未设置过时生效。
- 被本机其它软件占用的组合：保存失败并提示，旧快捷键继续可用。
- 页面管理里关掉的组件：其快捷键暂停注册；重新打开页面后自动恢复。
- 重启后快捷键保持（存 `prefs.json` 的 `shortcuts`）。
- 托盘/右键菜单「随手记…（当前组合）」跟随随手记的设置；页面被关或没有组合时只显示「随手记…」。

## 4. 必要依赖

无新增依赖（Electron `globalShortcut` 自带）。

## 5. 验收条件

1. `npm run typecheck`、`npm run build` 通过。
2. `prefs.json` 的 `shortcuts` 只含六个合法键；旧 `quickNoteShortcut` 能迁移到 `shortcuts.notes`。
3. e2e：`setShortcut('notes','Control+Alt+M')` 后系统级按键呼出随手记并聚焦；
   非法组合返回 `invalid` 且旧值保留；`setShortcut('notes', null)` 返回 `accelerator:null`
   且随后按 `Control+Alt+N` 不再呼出；`setShortcut('todo','Control+Alt+T')` 后系统级按键
   直达待办页；重复分配返回 `used` + `usedBy`；`setShortcut('todo', null)` 返回
   `accelerator:null`。
4. 设置窗口「快捷键」分区六行齐全，随手记默认显示，其它显示「未设置」；
   录入后键帽更新、`prefs.json` 同步；清除后恢复。
5. `e2e-settings-shell` 不回归；`e2e-notes` 其余用例不回归。

## 6. 不做什么

- 不做组合键冲突时自动换键；不做「快捷键已注册/失败」的全局气泡。
- 不做每个组件多动作/多快捷键（每个组件一条）。
- 不改变「快捷键呼出后保持展开直到用户收起」的既有 hold 行为。
- 不改岛内页面布局、不改随手记输入/保存逻辑。
- 不恢复自绘光标（上一轮用户已要求回原生）。
