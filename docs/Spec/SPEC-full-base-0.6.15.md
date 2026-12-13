# SPEC：以 0.6.13 全功能版为基线发布 0.6.15

## 一、目标

0.6.14 是「代码减半」实验版，删掉了桌宠、音乐/歌词、空间清理和全部 e2e 脚本。用户 2026-12-13 试用后确认这些功能仍需要，决定不再在瘦身版上逐块补回，而是**直接以 0.6.13 全功能代码为基线继续开发**，用 0.6.15 覆盖 0.6.14。

## 二、修改范围

- 从标签 `v0.6.13`（全功能版）恢复 `src/`、`scripts/`、`electron.vite.config.ts`、`README.md` 到当前 `main` 之上的任务分支。
- `docs/facts/` 恢复为 0.6.13 的产品事实（含空间清理、e2e、6 页），`docs/状态.md` 与版本历史按本次决定补记。
- 版本号从 0.6.14 升到 **0.6.15**；不新增、不改动任何产品行为。
- 0.6.14 的瘦身提交保留在 `main` 历史里，不回退历史、不 force push；0.6.15 通过正常提交覆盖文件树。

## 三、预期行为

- 岛恢复 6 页（0–5：待办 / 置物架 / 通知 / 日程 / 音乐 / 随手记）。
- 设置恢复 8 个分区（常规 / 快捷键 / 外观 / 页面管理 / 空间 / 桌宠 / 专注·喝水 / 关于）。
- 桌宠三种皮肤、独立窗口与自由走动可用；音乐页、歌词、网易云 CDP 可用；空间清理页可用。
- `scripts/` 下的 e2e 脚本恢复，后续开发可继续使用。
- 已装 0.6.14 的用户收到 0.6.15 更新后，功能回到全量版本。

## 四、必要依赖

- 无新增依赖；依赖清单与 0.6.13 相同（`package.json` 仅版本号不同，已用 diff 核对）。
- 运行数据兼容：0.6.14 期间写入的 `prefs.json` 键仍被 0.6.13 代码识别；页面索引回到 0–5。

## 五、验收条件

1. `npm run typecheck` / `npm run build` EXIT=0。
2. 打包产物版本为 0.6.15，asar 内含桌宠、音乐、空间模块与 `pet.html`。
3. 安装到 `D:\软件\灵动岛` 后启动日志 `version=0.6.15 packaged=true`。
4. 安装版展开有 6 个页面圆点；设置窗口 8 个分区含「空间」「桌宠」。
5. 桌宠切到 `petMode=free` 后窗口打开且坐标持续变化（会走动）。
6. 0.6.14 已验证的待办 / 置物架 / 通知 / 日程 / 随手记、快捷键、拖拽与更新检查不被破坏。

## 六、不做什么

- 不新增功能、不改 0.6.13 的产品行为。
- 不恢复 `feature/restore-pet-music`（0.6.14 + 桌宠/音乐补丁）这条旧分支，只保留作参考，不合入。
- 不回退 Git 历史、不 force push。
- 是否推送与创建 GitHub Release，按用户当次指示执行。

## 七、自检记录（2026-12-13）

- 基线核对 `[实测]`：`git diff v0.6.13..main -- package.json` 只有版本号差异；`git checkout v0.6.13 -- src scripts electron.vite.config.ts README.md docs/facts` 后工作区共 131 项改动。
- 类型检查 / 构建 `[实测]`：`npm run typecheck` EXIT=0；`npm run build` EXIT=0。
- 打包 `[实测]`：`electron-builder --win nsis -c.electronDist=node_modules/electron/dist -c.compression=normal` 成功；`release/Lingdong-Island-Setup-0.6.15.exe` **124,482,913 B** / SHA256 `86D81A3B…C2709F5`；`latest.yml` version 0.6.15；`win-unpacked` 的 `灵动岛.exe` FileVersion 0.6.15。
- asar `[实测]`：`npx asar list` 命中 `pet.html`、bean 图片、`SpaceSection`、`cleanupStore`、`musicStore` 等模块。
- 装机 `[实测]`：静默安装 `/S /D=D:\软件\灵动岛` 退出码 0；启动日志 `version=0.6.15 electron=45.2.1 packaged=true`。
- 安装版界面 `[实测]`（CDP，`--remote-debugging-port=9321`）：真实点击展开后 6 个页面圆点；设置窗口 8 个分区含「空间」「桌宠」；临时把 `petMode` 切到 `free` 后桌宠窗口出现，坐标依次为 `(300,13) → (300,-35) → (300,-42) → (315,-42) → (339,-42)`，确认在走动；截图 `.tmp/pet-full-0615.png`。验收后 `petMode` 保留为 `free`，方便用户继续看到桌宠。
- 未验证 `[未验证]`：0.6.13 原有的 e2e 全量脚本未重跑（本次未改其代码，只恢复文件）；真实播放下的歌词滚动、网易云取词、托盘原生菜单点击沿用既有未验证范围。
- 独立验收：本次未另起独立会话，按用户「尽快回到全功能版」的要求以自检 + 安装版实测交付；合并与发布按用户指示执行。
