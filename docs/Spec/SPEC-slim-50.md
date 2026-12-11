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
- 未验证（独立验收见第八节）：打包安装版、真实通知/日程到点提醒、文件拖入置物架、快捷键注册等依赖真实系统事件的路径；e2e 脚本已整体删除，本轮之后没有自动化回归。
- 说明：`docs/facts/` 仍描述删除前的产品形态。本分支是未合并的瘦身实验，是否合并、是否同步事实文档待用户决定，未擅自改写产品事实。

## 八、验收记录（独立验收，2026-12-11）

验收方：未参与本次实现的独立会话。初验对象 **`38649ac`**；初验后修复了两处由本次改动引入的页面索引回归，最终对象 **`e6acf8c`**，已做定向复核。报告：`.tmp/独立验收-slim-50.md`。

初验结论：五项验收条件全部通过，无阻断问题；报告同时指出随手记索引回归（音乐页删除后随手记从 5 前移到 4，三处判断仍按 5）。修复提交：

- `c6a3965`：网格卡随手记角标、快捷键聚焦标记 `=== 5 → === 4`。
- `e6acf8c`：聚焦 effect 消费端 `view !== 5 → view !== 4`；组件尺寸键上限与相关注释 `0..5 → 0..4`。

修复后复核 `[实测]`：

- `e6acf8c` 相对 `c6a3965` 仅 2 文件 4 行；`typecheck` / `build` 独立重跑 EXIT=0；工作区 clean。
- 全仓页面索引判断无 `5` 残留（`main/prefsStore.ts` 的 `parts.length > 5` 是快捷键段数校验，与页面索引无关）。
- 聚焦链路：`SHORTCUT_PAGES` 随手记 `page: 4` → `onOpenPage(4)` → `quickFocusPending` → `view === 4` 消费，静态链路闭合。
- 运行复核：新增一条随手记后 `data-page="4"` 卡片角标为 1，随手记页正常打开；5 张卡无串页；无运行时异常。

**最终结论：`e6acf8c` 通过，无阻断问题。**

非阻断记录（未在本轮修改）：

1. 4 个主进程文件与 `electron.vite.config.ts` 仍有注释提到 `pet.html`/宠物窗口/`cleanupStore`/已删环境变量；仅影响阅读。
2. 设置页通用行仍复用桌宠时期的 `.pet-set-*` 类名；命名遗留，无功能影响。
3. `scripts/` 已按 SPEC 整体删除，后续没有自动化回归；合并决策时需知悉。

未验证范围：打包安装版、真实通知到达、日程到点提醒、文件拖入置物架、全局快捷键的实际系统级触发（聚焦链路仅静态核对）、托盘/右键原生菜单点击、开机自启与更新完整链路、多显示器/全屏避让/抓屏等真实桌面事件。

## 九、合并、打包与装机（2026-12-11）

合并 `[实测]`：`slim-50` 以 `--no-ff` 合入 `main`，合并提交 **`4088f4b`**（父提交 `3161d5c` / `70dbade`），`git status` clean，未 push。

合并前补充清理 `[实测]`：

- `474e756`：删除无引用的 `src/main/fsUtil.ts`（104 行）；更新桌宠时期遗留注释与设置页 `.pet-set-*` 类名（改为 `.set-opt-*`，7 个类；无功能的裸 `.pet-set` 规则删除）。
- `3161d5c`：清掉最后一批注释里的「岛仔」残留。第八节非阻断记录 1、2 至此关闭。
- 事实文档已按瘦身结果同步：`docs/facts/` 下产品定义、功能清单、技术方案、数据规则、用户角色与用户故事、视觉设计规范、本机约束与踩坑、版本历史、里程碑均加了「已移除」标注或更新计数；第七节「docs/facts 仍描述删除前形态」的说明作废。

行数与构建 `[实测]`：`typecheck` / `build` EXIT=0；`src + scripts` 21,266 行不变（清理只动注释和 104 行死代码，净减另计）。

打包 `[实测]`：`ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` 指向 npmmirror，`npx electron-builder --win -c.electronDist=node_modules/electron/dist -c.compression=normal` EXIT=0。

- 安装包 `release/Lingdong-Island-Setup-0.6.13.exe`：122,713,453 B，SHA256 `F88705B91C042532C541C06899B570F5536B8CA7EFB2A0271A475C8B15B8E405`，sha512 `4WZldVEDSs+6GFUOvMymTToj7TcqC11veKSCWvTWu9GLKsmfxtyoM6o6ILiDHsfU1KsvpdjYVr2zxLs5dAtaPA==`。
- `latest.yml`：version 0.6.13，size / sha512 与上面的包一致；blockmap 129,106 B。
- `release/win-unpacked/resources/app.asar`：11,921,225 B，SHA256 `24A9BBCF5F0032FACAD2846E76580DE4ECE9162243A5BAFF1EA06EFDB790DB98`。

装机 `[实测]`：PowerShell `Start-Process -ArgumentList '/S','/D=D:\软件\灵动岛'` EXIT=0；`灵动岛.exe` FileVersion 0.6.13；装机 asar 大小与 SHA256 与 `win-unpacked` 完全一致。

安装版运行验证 `[实测]`：

- 启动日志：`version=0.6.13 packaged=true`、`autostart: ok pref=true os=true`、`shortcut notes registered: Control+Alt+N`、`shortcut quick registered: Control+Alt+Space`；4 进程常驻。
- 全局快捷键（PowerShell `keybd_event` 真实按键）：Ctrl+Alt+N → 岛展开、`page-4` 随手记、`.panel-title`「随手记」、`textarea.note-input` 获焦；Ctrl+Alt+Space → 打开独立快速输入窗（`quick.html`，标题「快速记一条」，`input.quick-input` 获焦）。
- 设置窗口：经 `window.island.openSettings('general')` 打开；左导航 6 项正常；`.set-opt-mode` 11 处 / `.set-opt-head` 3 处，旧 `pet-set` 类 0 处；计算样式 `display:flex`、`padding:9px 4px`、`font-size:13px`。
- 安装版隔离数据目录（`--user-data-dir=.tmp/installed-user`）复测：CDP 合成拖拽 `drop-installed.txt`（15 B）成功进入置物架（`shelfList` 返回 `size:15, missing:false`）；安排 13:49 的「安装版提醒验证」到点后，`notifyList` 出现真实 Windows 通知（title「日程提醒：安装版提醒验证」，body「现在是 13:49，该做这件事了」）。测试数据已清掉。
- 开发构建最终提交 `e6acf8c` 上也验证过同样两项，结果一致。

更新检查 `[实测]`：安装版（隔离数据目录）启动 60 秒后自动检查，返回 `update: none (latest 0.6.13)`。默认数据目录首轮遇 `net::ERR_CONNECTION_RESET`，10 分钟后重试，属网络瞬断。

仍未验证：tray 菜单与岛内右键原生菜单的真实点击（试过真实右键、CDP 可信右键、直接 `showAppMenu()` + 键盘选择，设置窗口均未打开，未取得失败证据）、多显示器 / 非 100% 缩放 / 全屏避让、真实重启自启。

发布状态：本节的记录写于发布前；实际已作为 `v0.6.14` 发布，见第十节。

## 十、发布 0.6.14（2026-12-11）

用户指示「开始上传 GitHub，直接 14 就行」，按 `Z` 位从 `0.6.13` 升到 `0.6.14`，不沿用旧版本号。

- 版本提交 `8620fb6`（`package.json` 0.6.14），合并提交 `a82652e`；标签 `v0.6.14` 指向 `8620fb6`。
- `typecheck` / `build` `[实测]`：EXIT=0。
- 打包 `[实测]`：`npx electron-builder --win -c.electronDist=node_modules/electron/dist -c.compression=normal` EXIT=0。安装包 122,713,503 B / SHA256 `220B565CE9EDD9474768D5996CDC7AE53A5E04CF71CA7E95B25EBF60F27EC9CD` / sha512 `PG5gJZoztkKlVSuH81qSkZcjnjvlqHtEUDOdrsGOUwYrAslgg+VVDOeXrbQtpqzImaOfqaP3m9nfNdkzW9yMug==`；blockmap 128,941 B；`latest.yml` size / sha512 与包一致。
- 装机 `[实测]`：静默安装 EXIT=0；`灵动岛.exe` FileVersion 0.6.14；装机 asar 11,925,565 B / SHA256 `0E7DCB24F60BBFEA2B3EA1A676E5CAD20137A4FB07B0D007E1A47E2F5DD0B661`，与打包产物一致；启动日志 `version=0.6.14 packaged=true`、`autostart: ok pref=true os=true`、双快捷键注册，4 进程常驻。
- 更新检查 `[实测]`：发布后重启复检，日志 `Update for version 0.6.14 is not available (latest version: 0.6.14)` → `update: none (latest 0.6.14)`。
- 推送 `[实测]`：`main` `c447053..a82652e`、标签 `v0.6.14` 均推送成功（`git rev-list --left-right --count origin/main...main` = `0 0`）。
- GitHub Release `[实测]`：`v0.6.14` 已创建（Latest，非草稿、非预发布），上传 exe / blockmap / `latest.yml` 三件套（122,713,503 / 128,941 / 362 B，与本地一致）；公开 `latest.yml` 返回 `version: 0.6.14`，sha512 与本地一致；原 Latest `v0.6.13` 已 PATCH 为 **Pre-release**，正文首行加「旧版本：已被 v0.6.14 取代」。
- 清理 `[实测]`：先用临时文件验证 `SendToRecycleBin` 行为，再把 `release/` 里的 0.6.13 安装包 / blockmap、`builder-debug.yml`、`win-unpacked` 移入回收站；现 `release/` 只剩 0.6.14 三件套。
- 仍未验证：托盘与岛内右键原生菜单真实点击、多显示器 / 非 100% 缩放 / 全屏避让、真实重启自启；真实浏览器下载 `latest.yml` 只核对了内容，未在另一台机器走完整更新流程。
