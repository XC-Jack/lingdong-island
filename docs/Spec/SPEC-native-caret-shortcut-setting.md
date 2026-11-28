# SPEC：原生光标 + 快捷键可自定义 + 打开便签不全选

- 日期：2026-11-28
- 分支：`notes-quick-hotkey`
- 关联：SPEC-quick-notes-hotkey、SPEC-quick-notes-caret、SPEC-notes-bottom-edge-caret、SPEC-settings-shell

## 1. 目标

用户三点反馈：

1. 「这个光标还是变回正常的吧，太丑了」——撤掉自绘的 4px 粗竖条，恢复原生插入光标。
2. 「在设置里面设置一个快捷键……按自己的习惯来设置」——随手记的全局快捷键不再固定
   `Ctrl+Alt+N`，在设置窗口里录入自己的组合键，改完立即生效、重启后保留。
3. 「标签不要一打开，字体就是全选状态」——打开已有便签进入编辑页时，不再全选正文，
   光标放在末尾。

## 2. 修改范围

- 光标（撤自绘）
  - `src/renderer/src/App.tsx`：删除 `CaretBar` 组件及两处调用（输入行、编辑页）。
  - `src/renderer/src/styles.css`：删除 `.note-caret-mirror`、`.note-caret-bar`、
    `note-caret-pulse`；`.note-input` / `.note-editor-input` 去掉 `caret-color: transparent`，
    恢复浏览器原生光标（跟随文字颜色）。
  - `scripts/e2e-notes.mjs`：N10k 改为断言「没有自绘竖条、caret 不是 transparent」。
- 快捷键自定义
  - `src/main/prefsStore.ts`：新增 `quickNoteShortcut?: string`（Electron accelerator 规范写法），
    `load()` 只接受非空短字符串；`applyPatch` 支持写入/清空（清空 = 回默认）。
  - `src/preload/index.ts`：`PrefsShape` 加字段；新增
    `setQuickShortcut(accel) → { ok, accelerator, error? }`。
  - `src/main/index.ts`：
    - 默认值仍是 `Control+Alt+N`（prefs 缺失时）；
    - 新增 `applyQuickCaptureShortcut(accel)`：新组合注册成功才注销旧组合；失败保留旧组合并返回
      `{ ok:false, error:'occupied' }`；启动时按 prefs 注册；
    - 新增 IPC `island:set-quick-shortcut`：校验格式 → 尝试注册 → 成功才写 prefs 并刷新托盘菜单；
    - 右键/托盘菜单「随手记…（当前组合键）」按当前值显示。
  - `src/renderer/src/settings/SettingsApp.tsx` + `settings.css`：常规页新增「随手记快捷键」行：
    显示当前组合（如 `Ctrl + Alt + N`），点「修改」进入录入态（窗口内捕获按键，
    Esc 取消）；要求至少一个修饰键或 F1–F24；保存成功/被占用分别给出提示；
    另有「恢复默认」。设置窗口与岛通过 `prefs:changed` 保持同步。
- 打开便签不全选
  - `src/renderer/src/App.tsx`：编辑已有便签的聚焦 effect 由 `el.select()` 改为
    `setSelectionRange(末尾, 末尾)`（与新建一致）。
- 文档：`docs/facts/功能清单.md`、`docs/facts/视觉设计规范.md`、`docs/facts/数据规则.md`
  （prefs 新字段）、`docs/facts/技术方案.md`（快捷键注册改为偏好驱动）、`docs/状态.md`。

## 3. 预期行为

- 输入行与编辑页显示系统原生插入光标（颜色跟随文字），不再有自绘粗竖条。
- 打开已有便签：不出现全选蓝底，光标在正文末尾，直接打字是追加。
  （单击/双击/拖选文字的选中行为不变。）
- 设置 → 常规 → 随手记快捷键：
  - 显示当前组合；点「修改」后按钮进入「按下组合键…」状态；
  - 按下合法组合（例：`Ctrl+Shift+J`、`Alt+F8`、`F9`）后立即保存并注册，
    按钮显示新组合；按 Esc 取消录入，不改动；
  - 组合被其它程序占用 / 格式不允许：提示失败，旧组合继续有效；
  - 「恢复默认」回到 `Ctrl+Alt+N`；
  - 修改后无需重启：立即可以在任意应用里按新组合呼出随手记；
  - 重启后仍是用户设置的组合（存 `prefs.json`）。
- 右键 / 托盘菜单里的「随手记…（组合键）」跟随当前组合显示。
- 快捷键被占用时应用照常启动，菜单入口始终可用。

## 4. 必要依赖

无新增依赖（Electron `globalShortcut` 自带）。

## 5. 验收条件

1. `npm run typecheck`、`npm run build` 通过。
2. DOM 中不存在 `.note-caret-bar` / `.note-caret-mirror`；输入框与编辑框的
   `caret-color` 不是 `transparent`。
3. 打开已有便签后 `selectionStart === selectionEnd === value.length`（无选中）。
4. 设置窗口录入 `Control+Alt+M` 后返回 `ok:true`，`prefs.json` 写入该值，
   `globalShortcut.isRegistered('Control+Alt+M')` 为真；系统级按键能呼出随手记。
5. 恢复默认后 `prefs.json` 不再存该字段（或存默认值），`Ctrl+Alt+N` 重新可用。
6. 注册失败的组合返回 `ok:false`，旧组合仍可用。
7. `e2e-notes` 全过（含新增快捷键改名/恢复用例）；`e2e-settings-shell` 不回归。

## 6. 不做什么

- 不做多动作快捷键表（本轮只把「随手记」这一条做成可自定义）。
- 不做快捷键冲突自动换键、不做占用检测以外的系统级提示。
- 不改随手记页布局、不改输入法/回车保存逻辑。
- 不做「禁用快捷键」开关（清空录入视为取消，快捷键始终有一条，可恢复默认）。
- 不改其它页面的选中/编辑行为。

## 7. 自检记录（2026-11-28）

- `npm run typecheck` / `npm run build` 均 EXIT=0。
- `scripts/e2e-notes.mjs` **PASS 79/0**：新增
  - N5a0 打开已有便签 `selectionStart === selectionEnd === value.length`（不全选）；
  - N10k 无 `.note-caret-bar` / `.note-caret-mirror`，`caret-color` 不是 `transparent`；
  - N13i–N13l 把快捷键改成 `Control+Alt+M` 后系统级按键能呼出随手记；非法组合 `NotAKey+`
    返回 `ok:false / invalid` 且旧组合保留；恢复默认 `Control+Alt+N` 成功。
- 回归：`e2e-settings-shell` **58/2**，两条仍是既有环境问题（S5a/S5d 本机通知库为空）。
- 设置窗口专项探针 `.tmp/probe-shortcut-ui.mjs`（临时，不进交付）：
  - 初始行显示 `Ctrl + Alt + N`，按钮「修改 / 恢复默认」；
  - 点「修改」进入「按下组合键…」，合成 `Ctrl+Shift+J` 后显示 `Ctrl + Shift + J` +
    「已生效，任何界面都可以按它呼出随手记」，`prefs.json` 写入 `"Control+Shift+J"`；
  - 点「恢复默认」回到 `Ctrl + Alt + N`，`prefs.json` 里该字段被删除（缺失 = 默认）。
  - 截图 `.tmp/settings-shortcut.png`：行布局与常规范式一致，提示不再换行。
- 编辑页源码核对：聚焦 effect 统一 `setSelectionRange(end, end)`；探针/e2e 均未见全选。
- **未验证**：真人手指按自定义快捷键（e2e 仍是 `keybd_event` 系统注入，但走真实
  `RegisterHotKey`）；「被其它程序占用」分支只用非法格式验证了返回结构，未找真实占用程序
  复验；原生光标闪烁的截图观感（截图通常抓不到系统 caret）；不同 DPI；打包安装版。
