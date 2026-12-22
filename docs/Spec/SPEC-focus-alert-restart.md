# SPEC：提醒窗每条提醒提供「完成」与「重新计时」两个按钮

## 一、目标

用户 2026-12-22 反馈：每次提醒弹窗时，希望每条提醒都提供两个选择——一个是「完成」，一个是「重新计时」。

现状（`SPEC-focus-alarm-alert`）：提醒窗每条提醒只有一个主按钮：专注结束「知道了」、喝水 / 其它提醒「已完成」。点掉后都是停铃并把对应计时从头开始（喝水还会杯数 +1）。

本次在每条提醒上增加第二个按钮「重新计时」，让用户可以把「这次做完了」和「这次先不做、过一会儿再提醒我」区分开。

## 二、修改范围

- `src/shared/types.ts`：`FocusAlert` 新增 `durationMin: FocusDuration | null`（仅专注结束提醒记录刚结束的时长，供「重新计时」再开一轮同样时长的专注；其它提醒为 null）。
- `src/main/focusStore.ts`：
  - `finishFocus()` 入队时带上 `durationMin`。
  - 新增 `restartAlert(id)`：移出该条队列并停铃；喝水只重设 `lastRemindedAt` / `day`（杯数不变）；其它提醒重设 `lastRemindedAt` / `day`；专注若当前没有进行中的会话，按原时长重新开始一轮专注。
  - 新增 IPC `focus:alert-restart`。
- `src/preload/index.ts`：暴露 `focusAlertRestart(id)`。
- `src/renderer/src/alert/AlertApp.tsx`：每条提醒两个按钮——原主按钮（`data-alert-ack`，文字沿用 `actionLabel`：专注「知道了」、喝水 / 其它「已完成」）+ 次按钮「重新计时」（`data-alert-restart`）。
- `src/renderer/src/alert/alert.css`：每条提醒改为「文字在上、按钮行在下靠右」，主按钮保持实心绿，次按钮为描边样式；高度相关常量同步调整（`src/main/alertWindow.ts`）。
- `scripts/e2e-alert.mjs`：补断言——DOM 有两个按钮；喝水点「重新计时」杯数不变且重新计时；其它提醒点「重新计时」重新计时；专注点「重新计时」新开一轮同长度专注；原「完成 / 知道了」行为不回归。
- 同步 `docs/facts/功能清单.md`、`docs/facts/数据规则.md`、`docs/facts/技术方案.md`、`docs/facts/视觉设计规范.md`、`docs/状态.md`。

## 三、预期行为

- 每条待确认提醒右侧 / 下方显示两个按钮：主按钮「完成了」（专注为「知道了」），次按钮「重新计时」。
- 点「完成 / 知道了」（`data-alert-ack`）：保持原有行为——移出队列；喝水杯数 +1 并重新计时；其它提醒重新计时；专注只消掉提醒。
- 点「重新计时」（`data-alert-restart`）：移出队列并停铃；喝水只是从现在起重新算一个间隔，**杯数不加**；其它提醒从现在起重新计时；专注结束且当前没有进行中的会话时，按原时长（25 / 45 / 60 分钟）重新开始一轮专注（已有进行中的会话则不覆盖，只消掉提醒）。
- 队列清空后停止响铃并隐藏窗口，与原来一致。

## 四、必要依赖

无新增依赖。

## 五、验收条件

1. `npm run typecheck` / `npm run build` EXIT=0。
2. `scripts/e2e-alert.mjs` PASS：每条提醒 DOM 同时有 `data-alert-ack` 与 `data-alert-restart`；A/C/D 原有「已完成 / 知道了」路径行为不回归；新增覆盖三类「重新计时」：其它提醒重置计时、喝水重置计时且杯数不变、专注重开一轮同长度会话。
3. 既有 `e2e-focus`、`e2e-reminders`、`e2e-focus-lifecycle` 全部 PASS。
4. 预览版人工验证：到点弹提醒窗能看到每条两个按钮；点「重新计时」后响铃停止、窗口消失、倒计时从满间隔重新开始（喝水杯数不变）。

## 六、不做什么

- 不做贪睡（snooze）延时自定义、不做二次确认。
- 不改系统通知的文案与点击行为（点通知仍等同「完成」）。
- 不改专注时长档位、不改托盘子菜单、不新增页面。
- 不改「完成 / 知道了」按钮的文字（沿用 `actionLabel`）。
- 不做提醒历史、统计。
- 不升版本号、不打包、不推送（按工程规则预览确认后再决定）。

## 七、自检记录（2026-12-22）

- `npm run typecheck` EXIT=0、`npm run build` EXIT=0 `[实测]`。
- `node scripts/e2e-alert.mjs` **PASS** `[实测]`：A 段 DOM 同时有已完成按钮与「重新计时」（`restart:"重新计时"`），原「已完成」清空 + 重新计时 + 窗口隐藏不回归；C 段两条提醒各两个按钮；E 其它提醒点「重新计时」清空 + 重新计时并写回 `focus.json` + 窗口隐藏；F 喝水点「重新计时」杯数保持 3 不变 + 重新计时 + 窗口隐藏；G 专注结束点「重新计时」新开 25 分钟会话并写回 `focus.json` + 窗口隐藏。
- 既有回归 `[实测]`：`scripts/e2e-focus.mjs` PASS、`scripts/e2e-reminders.mjs` PASS（A–J）、`scripts/e2e-focus-lifecycle.mjs` PASS（A–G）。
- 布局探针 `[实测]`（`.tmp/probe-restart.mjs`，隔离数据目录 3 条提醒同时到点）：窗口 400×412，`alert-list` `scrollH 332 = clientH 332` 无滚动条，每条 card 高 104、按钮行文字「重新计时 | 已完成」；首版 `ALERT_H_PER_ITEM=110` 时差 5px 出滚动条，已调为 114。
- 未验证：真实响铃与点击的人耳 / 鼠标路径、打包安装版；未合并 `main`、未打包、未升版本号。

## 八、验收记录（2026-12-22，独立验收）

- 验收对象：分支 `reminder-kinds`，固定提交 `25a13da231225a49f1057ecdf7f0c3cac3c40d2b`（短哈希 `25a13da`）；`git merge-base --is-ancestor f827311 25a13da` EXIT=0，确认包含上一轮 `f827311`。开工时 `git status --short` 无输出，工作区干净。
- 验收方式：独立会话只读审查 `src/main/focusStore.ts`、`src/main/alertWindow.ts`、`src/renderer/src/alert/AlertApp.tsx` 等实现，并实际运行类型检查、构建、四个指定 E2E 与自写隔离探针；未修改 `src/`、`scripts/` 或用户真实数据。

### 验收条件逐项

1. **PASS**：`npm run typecheck` EXIT=0，`npm run build` EXIT=0。实际以 `npm --prefix "D:\Users\honor\Documents\Project\灵动岛" run typecheck/build` 执行；日志为 `.tmp/independent-typecheck-20261222.log`、`.tmp/independent-build-20261222.log`。
2. **PASS**：`node scripts/e2e-alert.mjs` EXIT=0，A–H 全部 PASS。实测每条提醒同时有 `data-alert-ack` / `data-alert-restart`；原「已完成 / 知道了」路径不回归；其它提醒、喝水、专注三类重新计时均通过；记录型主按钮 `count +1` 也通过。
3. **PASS**：`node scripts/e2e-reminders.mjs` EXIT=0（A–M）、`node scripts/e2e-focus.mjs` EXIT=0（1–7）、`node scripts/e2e-focus-lifecycle.mjs` EXIT=0（A–G）。
4. **PASS（隔离预览实测，物理鼠标与人耳听感除外）**：自写 `.tmp/independent-acceptance-probe.mjs` 使用 `scripts/isolate-userdata.mjs`，最终整批 7/7 PASS、EXIT=0。三条提醒同时到点时真实 Electron 提醒窗为 400×412，`alert-list clientHeight=scrollHeight=332`、`clientWidth=scrollWidth=350`，文档 `scrollHeight=412`、`scrollWidth=400`，三条卡片及按钮均在视口内，无裁切和异常滚动条；每条按钮均为「重新计时 / 已完成」。证据：`.tmp/independent-acceptance-probe-rerun-20261222.log`、`.tmp/independent-alert-3.png`。

### 补充路径核对

- **PASS**：喝水「重新计时」杯数保持 3，计时推进；提醒型「重新计时」不标 `doneDay`、不计数，并在再次写入过期时间后重新入队；专注结束「重新计时」按 25 分钟新开一轮。已有 45 分钟进行中会话时，旧 25 分钟专注提醒点「重新计时」不会覆盖现有会话。
- **PASS**：专注结束主按钮仍为「知道了」，点后只清空该提醒，喝水杯数、其它提醒的 `count` / `doneDay` / `lastRemindedAt` 均不变，也不会新开会话。
- **PASS**：队列清空后提醒窗隐藏由 E2E 实测；`AlertApp.tsx` 在 `alerts.length` 变为 0 时清理音频定时器并关闭 `AudioContext`。人耳是否听到停止未验证。

### 实际命令与输出摘要

- 四个 E2E 均以 `node "D:\Users\honor\Documents\Project\灵动岛\scripts\<脚本名>"` 运行，输出分别保存为 `.tmp/independent-e2e-alert-20261222.log`、`.tmp/independent-e2e-reminders-20261222.log`、`.tmp/independent-e2e-focus-20261222.log`、`.tmp/independent-e2e-focus-lifecycle-20261222.log`，全部 EXIT=0，无 FAIL。
- 自写探针首轮为 6 PASS / 1 FAIL，FAIL 是探针 B 段返回汇总时自身变量 `before` 的块级作用域错误（`ReferenceError`），不是产品断言失败；只修正探针后整批重跑，最终 **7 PASS / 0 FAIL，EXIT=0**。首轮与重跑日志均保留。
- 测试前已停止 3 个项目预览 Electron 进程；探针结束后项目 Electron 进程数为 0。真实 `%APPDATA%\lingdong-island\focus.json` 测试前后 SHA-256 均为 `E268A9FB5EF16B71937A14D8AD2B78840E79394414D2587A316A486504C70F8D`，隔离测试未改动真实数据。

### 未验证范围

- 未做物理鼠标点击、人耳铃声 / 停铃听感验证；按钮通过真实 Electron 页面中的 CDP 合成点击验证。
- 未验证打包安装版、多显示器与独占全屏下的提醒窗表现。
- 未验证真实跨午夜；跨天行为在另一份 SPEC 的独立探针中以昨日数据重启验证。

**总结论：通过。阻断问题：无。**
