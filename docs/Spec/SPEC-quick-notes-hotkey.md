# SPEC：随手记全局快捷键（随时呼出）

- 日期：2026-11-28
- 分支：`notes-quick-hotkey`
- 关联：SPEC-quick-notes / wall / input-menu / unified-input / title-compose
- 前情：首版 `SPEC-quick-notes.md` 里用户明确「快捷键晚点再弄」，之后多轮都写明
  「全局快捷键留待下一轮」。本轮随手记交互收口并合入 `main` 后，用户说「继续往后开发」，
  接的就是这条。

## 1. 目标

随手记得的核心场景是「创作时突然有想法，直接打开记下来」。现在必须先用鼠标点岛、
再点第 6 页才进得去，打断思路。加一个**全局快捷键**：在任何应用里按下
`Ctrl+Alt+N`，岛直接展开到「随手记」页，光标落进输入框，马上可以打字。

## 2. 修改范围

- `src/main/index.ts`
  - 引入 `globalShortcut`，应用就绪后注册 `Control+Alt+N`；退出时注销；
  - 新增 `quickCapture()`：找回手动隐藏的岛 → 显示并置顶 → 给渲染层发
    `notes:quick-capture`；
  - 托盘/岛右键菜单加一项「随手记…」，点击走同一个 `quickCapture()`（注册失败、
    或用户不知道快捷键时的兜底入口）；
  - 注册失败（被其它应用占用）只写 `startup.log`，不弹窗、不影响启动。
- `src/preload/index.ts`
  - 新增 `onQuickCapture(cb)` 订阅 `notes:quick-capture`，返回取消订阅函数。
- `src/renderer/src/App.tsx`
  - 订阅快捷键事件，计数 `quickCaptureTick`；
  - 收到后：若收起则展开，切到第 6 页（随手记）并进入页面视图；已在其它页也直接跳过去；
  - `quickCaptureTick` 传给 `NotePanel`，由面板把焦点放进输入框（正在编辑时放进编辑框，
    不打断已有草稿）。
- `src/renderer/src/App.tsx` 的 `NotePanel`
  - 新增 `focusTick` prop；变化时聚焦输入框、光标放末尾；编辑/新建中则聚焦编辑框。
- `scripts/e2e-notes.mjs`
  - 新增 N13：用系统级按键模拟（`keybd_event`）触发 `Ctrl+Alt+N`，断言岛展开、落在
    随手记页、`.note-input` 获得焦点；再按一次仍保持。
- 文档：`docs/facts/功能清单.md`、`docs/facts/技术方案.md`（若快捷键归属系统能力一节）、
  `docs/facts/用户角色与用户故事.md`（US-042）、`docs/状态.md`。

## 3. 预期行为

- 任意应用在前台时按 `Ctrl+Alt+N`：
  - 岛若收起，展开；若被「暂时隐藏」，先恢复再展开；
  - 页面直接落在第 6 页「随手记」，不经过组件网格；
  - 输入框自动获得键盘焦点、光标在末尾，直接打字就是记新内容；
  - 岛若已展开在别的页，同样直接跳回随手记页。
- 正在编辑一条便签时触发：不退出编辑页、不丢草稿，只把焦点放回编辑框。
- 输入框里已有未提交的文字时触发：保留原文，只聚焦，不清空。
- 再按一次快捷键：已在随手记页时只重新聚焦，不重复切页/重放动画。
- 托盘/岛右键菜单「随手记…」与快捷键行为完全一致。
- 快捷键注册被占用时：应用照常启动，菜单入口仍可用；`startup.log` 留一行 `WARN`。
- 快捷键固定为 `Ctrl+Alt+N`，本轮不做自定义。

## 4. 必要依赖

无新增依赖（Electron 自带 `globalShortcut`）。

## 5. 验收条件

1. `npm run typecheck`、`npm run build` 通过。
2. 应用启动后 `globalShortcut.isRegistered('Control+Alt+N')` 为 true（本机未被占用时）。
3. 收起态按快捷键：岛展开、页面为随手记、`.note-input` 是 `document.activeElement`。
4. 展开在其它页时按快捷键：直接切到随手记页并聚焦输入框。
5. 手动隐藏后按快捷键：岛恢复并展开到随手记页。
6. 编辑页打开时按快捷键：仍在编辑页，焦点在编辑框，草稿不丢。
7. 托盘/右键菜单「随手记…」效果与快捷键一致。
8. `e2e-notes` 全过；受影响 e2e 不回归。

## 6. 不做什么

- 不做自定义快捷键设置界面、不做多套组合键。
- 不改 `notes.json`、不改随手记页内部交互。
- 不做「快捷键直接弹出独立小窗」或系统级悬浮输入框。
- 不做快捷键冲突时的自动换键（只记录 + 菜单兜底）。

## 7. 自检记录（2026-11-28）

- `npm run typecheck` / `npm run build` EXIT=0。
- `scripts/e2e-notes.mjs` **PASS 73/0**，新增 N13a–N13g：
  - N13a 启动日志确认 `Control+Alt+N` 注册成功；
  - N13b Esc 收起；N13c 用系统级 `keybd_event` 发 Ctrl+Alt+N → 岛展开并直达随手记页；
  - N13d 输入框是 `document.activeElement`；
  - N13e 离焦后再按一次仍停在随手记页并重新聚焦；
  - N13f 从待办页按快捷键直接跳回随手记并聚焦；
  - N13g 手动隐藏后按快捷键恢复岛并直达随手记。
- **避让态专项探针**（`.tmp/probe-hotkey-avoid.mjs`，临时文件不进交付）：先造最大化窗口让岛自动避让（Win32 层确认不可见）→ 按快捷键 → 岛可见、页为随手记、输入框聚焦，且 2.5 秒后仍可见（`quickHold` 压住避让）；再测「最大化前台 + 手动隐藏」→ 快捷键恢复后同样保持可见（确认 `restoreIsland` 的 `tempVisible` 已被 hold 的 `apply(false)` 清掉，不会被 `checkCursor` 收走）。
- 回归：`e2e-fullscreen-misjudge` **7/0**、`e2e-app-menu-collapse` **4/0**。
  `e2e-avoid-mode` **16/2**（M3c、M10b）与 `e2e-fullscreen-avoid` **11/1**（A2c）都是
  「无边框最大化（F11 形状）盖住任务栏」判定；本机任务栏自动隐藏时工作区 = 整屏
  （F4 探针 `work=1920x1080`），这条判据本来就分不出来。已用 `git stash` 回到本轮改动前
  重跑 `e2e-avoid-mode`，**同样是 16/2、同样两行**，确认与本轮无关。
  `e2e-pages-custom` 5/2（P1a/P5a 收起态时钟被真实歌词条顶掉）、`e2e-settings-shell` 58/2
  （S5a/S5d 本机通知库为空）、`e2e-banner-fit` 2/2（收起态宽 400 = 歌词条模式 + 通知库为空），
  均为既有环境问题。
- **未验证**：真人手指按物理快捷键（e2e 与探针都是 `keybd_event` 系统注入，主进程走的是真实
  `RegisterHotKey` 路径，但不等同于实体键盘）；与本机所有其它软件的组合键冲突未穷举；
  打包安装版里的注册（本轮未打包）；独立验收。

## 8. 用户验收

- 2026-11-28 用户「先合并，然后继续往后开发」，按既有待办「全局快捷键留待下一轮」实现；
  预览待用户确认。
