# SPEC：随手记（MVP）

- 日期：2026-11-28
- 分支：`quick-notes`
- 关联：SPEC-island-widget-grid、SPEC-settings-shell、SPEC-music-page（页面索引与一次性补入模式）

## 1. 目标

给岛加一个「随手记」页面：创作或做事过程中突然有想法、临时要记点什么时，点岛 → 组件网格 →
「随手记」卡片，输入框里写一句、回车即存，列表按时间倒序展示，可单条删除。数据存本机
`userData/notes.json`，重启不丢。

本轮只做**最基础的 MVP**，先给用户看形态：

- 入口只有组件网格里的「随手记」卡片（第 6 页，索引 5）。
- 记录形态为**便签列表**：一条一个想法，带时间，最新在上，可删除；不做编辑、不做分类、不做搜索。
- **全局快捷键（随时呼出）本轮不做**，用户明确「快捷键晚点再弄」。

## 2. 修改范围

- `src/shared/types.ts`：新增 `Note { id, text, createdAt }`。
- `src/main/noteStore.ts`（新增）：`notes.json` 的 `notes:list` / `notes:add` / `notes:remove`，
  写法对齐 `todoStore.ts`（整份读写、写失败不报错）。
- `src/main/index.ts`：启动时 `setupNoteStore()`。
- `src/preload/index.ts`：新增 `notesList` / `notesAdd` / `notesRemove`；`PrefsShape` 加 `noteIntro`。
- `src/main/prefsStore.ts`：页面索引上限 4 → 5；新增 `NOTE_PAGE = 5` 与一次性补入
  `noteIntro`（对齐 `musicIntro`：老用户 `pagesCustom` 里追加第 6 页，补过一次就置 true，
  用户以后自己关掉不再自动冒出来）。
- `src/renderer/src/App.tsx`：
  - 新增 `IcoNote` 与 `PAGE_META` 第 6 项（`随手记`）。
  - 新增 `NotePanel`：输入框（回车保存、Shift+回车换行）、列表（倒序、时间、删除、空态、内部滚动）、
    条数上抛给网格卡。
  - 页面渲染三元链加 `page === 5`；网格卡的 meta/sub/条数补第 6 项。
  - `defaultPagesCustom().pages` 加 5；`normalizePagesCustom` 上限 5。
- `src/renderer/src/settings/PageManagerSection.tsx`：默认页、范围校验、`PAGE_META` 加「随手记」。
- `src/renderer/src/styles.css`：`.island.expanded.page-5 { height: 292px }`；`.note-*` 样式。
- `scripts/e2e-notes.mjs`（新增）：网格出现卡片 → 打开 → 输入回车新增 → 列表/时间/条数 →
  删除 → 重启后仍在 → 页面管理可关闭。
- `docs/facts/功能清单.md`、`docs/facts/数据规则.md`、`docs/facts/视觉设计规范.md`、
  `docs/facts/用户角色与用户故事.md`、`docs/状态.md` 同步。

## 3. 预期行为

- 组件网格出现第 6 张卡「随手记」；点开进入随手记页（岛尺寸 340×292 布局 px，视觉 255×219）。
- 输入框为空或只有空白时回车不保存，按钮不置灰但点了无效。
- 输入内容后按回车：保存到 `notes.json`，输入框清空，新条目出现在列表最上方。
  Shift+回车在输入框内换行。
- 列表每条显示正文与时间（当天只显示 `HH:mm`，非当天显示 `MM-DD`）；正文自动换行，
  列表超出高度在页面内部滚动。鼠标移到条目上出现删除按钮，点删除立即移除。
- 空列表显示「还没有随手记，想到什么就写下来」。
- 记录在重启后仍在；卸载程序不删数据（沿用 `userData` 约定）。
- 「页面管理」里能看到并勾选/取消「随手记」；老用户升级后一次性补入第 6 页，之后手动关闭不再自动出现。

## 4. 必要依赖

无新增依赖。沿用 Electron IPC + JSON 文件存储 + React。

## 5. 验收条件

1. `npm run typecheck`、`npm run build` 通过。
2. 网格第 6 张卡存在且可打开随手记页；页面标题与图标正确。
3. 回车新增：输入框清空、列表新增一条且位于最上、时间显示合理；空白输入不新增。
4. 删除单条生效；重启后列表不变。
5. 老 `prefs.json`（`pages` 无 5）启动后自动补入第 6 页一次；手动取消勾选后重启不再出现。
6. `scripts/e2e-notes.mjs` 全过；受影响的 `e2e-pages-custom` 页面数量断言同步更新后通过。

## 6. 不做什么

- 不做全局快捷键、托盘入口、收起态常驻入口（下一轮按用户需要再加）。
- 不做编辑、标签、分类、搜索、置顶、拖拽排序、Markdown、富文本、导出。
- 不把随手记并入待办/日程，不做提醒。
- 不做云同步、多端、账号。
- 不改通知、置物架、音乐等其它页面的行为。

## 7. 自检记录（2026-11-28）

- `npm run typecheck` / `npm run build` EXIT=0。
- `scripts/e2e-notes.mjs`（隔离 userData，端口 9321）：**PASS 23/0**。
  - N1 老数据 `pages:[0..4]`、无 `noteIntro` 启动后补上 5 并落标记；
  - N2 网格 6 张卡、第 6 张名为「随手记」、点开空态正确；
  - N3 输入回车 → 列表 +1、正文/时间正确、输入框清空、`notes.json` 落盘 1 条；
  - N4 第二条排在最上；
  - N5 删除后列表与 `notes.json` 同步剩 1 条；
  - N6 重启后仍 6 张卡、记录还在（迁移不重复）；
  - N7 设置「页面管理」能取消随手记页，写回 prefs，重启不复活（岛内剩 5 张卡）。
- 回归（受页面数/设置页行数影响）：
  - `e2e-settings-shell` **PASS 60/0**（首次运行 S12c/d/g 报「观测器 0 帧」失败，原样重跑通过——设置窗口 rAF 被系统/遮挡节流，属环境抖动；断言行数 11→12、默认页 5→6、S10 拖拽期望数组同步加 5）；
  - `e2e-widget-drag` **PASS 17/0**（基线补 `noteIntro:true`，保持 5 卡）；
  - `e2e-pages-custom` **PASS 7/7**（三份偏好补 `noteIntro:true`）；
  - `e2e-music` **PASS 47/0/1 跳过**（基线补 `noteIntro:true`；M5 迁移段同样补标记，保持 4/5 圆点断言）。
- **未验证**：真人观感；长文本/很多条时的滚动与高度；中文输入法候选框回车（代码按 `isComposing` 跳过提交，未手工验证）；真实用户 prefs 迁移只跑过隔离数据；独立验收未做。

## 8. 用户验收

- 2026-11-28 用户要求「先做一个 demo，mvp 版本，我先看看如何」，并确认：先最基础的入口（不做快捷键）、
  记录形态用便签列表。
- 2026-11-28 预览后用户回复「我试验过了没什么问题」，确认 MVP 形态通过，并授权先合并；
  已用 `--no-ff` 合入 `main`（合并提交 `ffda50b`）。未发版、未装机。独立验收仍按批次统一做。
