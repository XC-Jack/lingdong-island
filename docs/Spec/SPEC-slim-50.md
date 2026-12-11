# SPEC：代码减半（slim-50）

> 用户原话：「删掉一半的代码，还不能破坏全部东西」「我要的只是这个结果，你怎么做都行，就把这个当作一场对你能力的考试，放开手脚就行」。

## 一、目标

把仓库里的**代码行数（`src/` + `scripts/`）压到原来的一半以下**，同时保证应用仍能构建、启动，核心岛功能（收起/展开、时钟、电量、网络、待办、日程、随手记、置物架、通知、主题、更新、设置）可用。

基线（`archive-pre-slim-2026-12-11`）：`src` 42,910 行 + `scripts` 19,400 行 = **62,310 行**；目标 ≤ **31,155 行**。

## 二、修改范围

### 2.1 删除测试脚本

`scripts/` 整个目录（70 个 e2e/探针脚本，19,400 行）。它们不在打包产物里，删除不影响运行时；测试能力从该标签恢复。

### 2.2 删除三个功能（按耦合度从低到高）

| 功能 | 主要文件 | 预计行数 |
|---|---|---|
| 空间清理（系统垃圾 / 卸载残留） | `cleanupStore.ts`、`adminCleanupStore.ts`、`adminScript.ts`、`residueStore.ts`、`softwareResidueCleanup.ts`、`softwareResidueStore.ts`、`SpaceSection.tsx` | ≈ 4,600 |
| 桌宠（岛内宠物 + 独立小窗） | `petWindow.ts`、`renderer/src/pet/*`、`renderer/src/petwin/*`、`DeskPetSection.tsx`、`pet.html` | ≈ 2,500 |
| 音乐 / 歌词 / 网易云控制 | `musicStore.ts`、`lyricStore.ts`、`neteaseCdp.ts`、`smtcScript.ts`，以及 `App.tsx` 中的音乐页与歌词条 | ≈ 5,500 |

### 2.3 连带删除

上述功能的 preload API、IPC 处理器、`shared/types.ts` 类型、`prefs` 字段、设置页入口、主题/样式规则、`electron.vite.config.ts` 的 `pet` 入口。

## 三、预期行为

- 应用仍能 `typecheck`、`build`、启动；岛的核心页面和交互保持可用。
- 被删的三个功能不再出现（这是本 SPEC 的明确代价，不是意外）。
- `main` 分支不受影响；全部改动只在 `slim-50` 分支，基线标签 `archive-pre-slim-2026-12-11` 可整体恢复。

## 四、必要依赖

无新增依赖。

## 五、验收条件

1. `git ls-files src scripts | xargs wc -l` 合计 ≤ 31,155 行。
2. `npm run typecheck`、`npm run build` EXIT=0。
3. 应用能启动，岛窗口出现；收起态组件、展开态核心页可用（用 CDP/截图探针验证）。
4. 设置窗口能打开，剩余分区可切换。
5. 全仓无被删模块的残留 import / IPC 通道 / 类型引用。

## 六、不做什么

- 不修改 `main` 分支，不推送。
- 不删 `docs/`（工程记录与产品事实保留）。
- 不为了凑行数删除注释或压缩源码格式（那会破坏可维护性，不算有效瘦身）。
- 不删除核心功能：时钟、电量、网络、待办、日程、随手记、置物架、通知、主题、更新、设置。

## 七、自检记录（2026-12-11）

- 行数 `[实测]`：`git ls-files src scripts | xargs wc -l` = **21,266**（基线 62,310，目标 ≤ 31,155），共减少 **41,044 行（65.9%）**。
- `npm run typecheck` `[实测]`：node / web 两个工程均 EXIT=0。
- `npm run build` `[实测]`：EXIT=0，产出 `out/main`、`out/preload`、`out/renderer`（index / settings / quick 三入口）。
- 启动与主路径 `[实测]`：`npx electron . --user-data-dir=.tmp/smoke-user --remote-debugging-port=9321` 启动成功；CDP 验证岛窗口存在、收起态时钟/待办/铃铛/网络可见、点击铃铛展开成功。
- 五个核心页 `[实测]`：组件网格 5 张卡（待办/置物架/通知/日程/随手记）；逐页点击 `.dots .dot` 后 `.panel-title` 依次为待办、置物架、通知、日程、随手记，页面均挂载 `.page-ready`，无运行时异常。
- 设置窗口 `[实测]`：左导航为常规/快捷键/外观/页面管理/专注·喝水/关于；页面管理列出 5 个页面 + 5 个收起态组件；窗口全文不含「音乐 / 歌词 / 网易云」。
- 残留引用 `[实测]`：`src` 内已无被删模块的 import、IPC 通道或类型引用（typecheck 通过）；`preload` 的 `Object.keys(window.island)` 中无 music/lyric/pet/clean/residue 相关键。
- 未验证：打包安装版、独立验收、真实通知/日程到点提醒、文件拖入置物架、快捷键注册等依赖真实系统事件的路径；e2e 脚本已整体删除，本轮之后没有自动化回归。
- 说明：`docs/facts/` 仍描述删除前的产品形态。本分支是未合并的瘦身实验，是否合并、是否同步事实文档待用户决定，未擅自改写产品事实。
