# SPEC：定时提醒分「提醒型 / 记录型」两种，提醒型完成后当天不再弹

## 一、目标

用户 2026-12-22 反馈两点：

1. 起身活动这类提醒：点「已完成」后当天不要再继续弹（第二天自动恢复）。
2. 添加项升级为两类：
   - **记录型**：像喝水，点「已完成」记一次数并继续按间隔提醒。
   - **提醒型**：像起身活动，到点提醒，点「已完成」后当天不再弹、明天恢复。
   自定义添加时由用户自己选择类型（2026-12-22 用户确认）。

## 二、修改范围

- `src/shared/types.ts`：
  - 新增 `FocusReminderKind = 'remind' | 'record'`。
  - `FocusReminder` 新增 `kind: FocusReminderKind`、`count: number`（记录型当天完成次数）、`doneDay: string | null`（提醒型当天已完成日期）。
- `src/main/focusStore.ts`：
  - `normalizeReminders`：旧数据缺 `kind` 按 `'remind'`；按 `kind` 归一化 `count` / `doneDay`（非当天清零）。
  - `ensureDay`：跨天把每条提醒的 `lastRemindedAt` 清空、`count` 归零、`doneDay` 清空（提醒型次日自动恢复）。
  - `checkReminders`：提醒型 `doneDay === 今天` 时跳过，不再弹系统通知与提醒窗；记录型照常循环。
  - `resetReminder`（设置页「已完成」/ 点系统通知）：提醒型标记 `doneDay = 今天` 并重设 `lastRemindedAt`；记录型 `count + 1` 并重设 `lastRemindedAt`。
  - `ackAlert`（提醒窗主按钮「已完成」）：`kind=reminder` 时按该条提醒的类型走同一套：提醒型标当天完成、记录型计数 +1 并重新计时。
  - `restartAlert`（提醒窗「重新计时」）：两种类型都只重设 `lastRemindedAt`，不计数、不标完成。
  - `focus:reminder-add` 接收第三参 `kind`（缺省 / 非法按 `'remind'`）。
  - `focus:reminder-update` 开关从关到开时若为提醒型，顺手清 `doneDay`（重新启用即重新开始）。
- `src/preload/index.ts`：`focusReminderAdd(name, interval, kind?)` 增加类型参数（缺省 `'remind'`，旧调用兼容）。
- `src/renderer/src/settings/FocusSection.tsx`：
  - 添加区新增两段式类型选择「提醒型 / 记录型」（`data-kind-option`），自定义添加时按所选类型传参；预设「起身活动 / 护眼休息」按提醒型，「喝水」仍走原有喝水行（记录型）。
  - 每行名称旁显示类型小标签（记录型 / 提醒型）；提醒型行副标题在当天完成后显示「今天已完成，明天自动恢复」、且「已完成」按钮置灰；记录型行副标题显示「今天已记录 N 次」+ 倒计时。
  - 卡片顶部说明写明两种类型的区别。
- `src/renderer/src/settings/settings.css`：类型选择器、类型小标签样式。
- `scripts/e2e-reminders.mjs` / `scripts/e2e-alert.mjs`：补提醒型当天完成后不再弹、次日恢复、记录型计数、提醒窗两类按钮在该类型下的行为断言。
- 同步 `docs/facts/功能清单.md`、`docs/facts/数据规则.md`、`docs/facts/视觉设计规范.md`、`docs/状态.md`；新建本 SPEC。

## 三、预期行为

- 每条其它提醒有类型：提醒型（默认，旧数据同）或记录型。
- 提醒型：到点弹系统通知 + 提醒窗响铃；点提醒窗「已完成 / 知道了」（即主按钮）、点系统通知、在设置页点「已完成」→ 该条标记今天已完成：停铃、当天后续不再弹；设置页显示「今天已完成，明天自动恢复」，按钮置灰，开关仍在；次日跨天自动清空完成标记并重新计时。点「重新计时」→ 仅重新计时，当天仍会再提醒，不标记完成。
- 记录型：到点弹提醒窗；点主按钮「已完成」→ 当天计数 +1 并重新计时、继续按间隔提醒；点「重新计时」→ 只重新计时、计数不变。
- 设置页添加区：预设「＋ 起身活动 / ＋ 护眼休息」为提醒型，「＋ 喝水」为喝水行（记录型）；自定义名称添加前可在「提醒型 / 记录型」中选择（默认提醒型）。
- 喝水本身行为不变（杯数 +1、继续循环）。

## 四、必要依赖

无新增依赖。

## 五、验收条件

1. `npm run typecheck` / `npm run build` EXIT=0。
2. `scripts/e2e-reminders.mjs` PASS：新增覆盖——自定义添加可指定 `kind`（缺省 `remind`）；提醒型完成后写入 `doneDay=今天`，到点检查跳过、不再入队；跨天归一化后 `doneDay` 清空、`count` 归零、`lastRemindedAt` 清空；记录型完成后 `count + 1` 并重新计时。
3. `scripts/e2e-alert.mjs` PASS：提醒型提醒窗主按钮点后 `doneDay=今天`；「重新计时」不标完成；记录型主按钮 `count + 1`；现有 A–G 全部不回归。
4. 既有 `e2e-focus`、`e2e-focus-lifecycle` PASS。
5. 预览版人工验证：设置页添加区能选「提醒型 / 记录型」；添加一条提醒型（如起身活动）到点后在提醒窗点「已完成」，设置页该行显示「今天已完成，明天自动恢复」且当天不再弹；点「重新计时」仍会在之后提醒。

## 六、不做什么

- 不改喝水的独立数据结构与杯数逻辑（喝水固定为记录型，不能改成提醒型）。
- 不做历史统计 / 图表；`count` 只记当天，跨天归零。
- 不做“仅提醒型允许改类型”的二次编辑；添加时选定后不提供行内切换类型（要换类型可移除后重新添加）。
- 不改专注结束提醒的行为（仍是主按钮「知道了」只消掉、次按钮「重新计时」再开一轮）。
- 不升版本号、不打包、不推送。

## 七、自检记录（2026-12-22）

- `npm run typecheck` EXIT=0、`npm run build` EXIT=0 `[实测]`。
- `node scripts/e2e-reminders.mjs` **PASS** `[实测]`：A 缺省 kind=remind / count=0 / doneDay=null；B 自定义添加可指定 record、预设为 remind；D 提醒型完成后 `doneDay=今天`；K 提醒型当天已完成时到点检查跳过、不入队、不推进计时；L 跨天 `doneDay` 清空、`count` 归零并重新计时；M 记录型完成后 `count 0→1`、不标 doneDay、写回 `focus.json`。
- `node scripts/e2e-alert.mjs` **PASS** `[实测]`：A 提醒型主按钮完成后 `doneDay=今天` 并写回；E 「重新计时」不标完成（`doneDay=null`）；H 记录型主按钮完成后 `count 0→1`、不标 doneDay；A–G 既有断言不回归。
- 既有回归 `[实测]`：`e2e-focus` PASS、`e2e-focus-lifecycle` PASS。
- 设置页渲染探针 `[实测]`（`.tmp/probe-kinds.mjs`，隔离数据目录）：默认选中「提醒型」，切到「记录型」后自定义添加「维生素」生成 `kind=record`；行内标签与副标题正确（起身活动「提醒型｜今天已完成，明天自动恢复｜已完成置灰」、吃药「记录型｜今天已记录 3 次 · 距下次约 55 分钟」、喝水「记录型」）；添加区一行放下「提醒型 / 记录型 + 输入框 + 添加」，页面无横向溢出；截图 `.tmp/probe-kinds.png`、`.tmp/probe-kinds-add.png`。
- 未验证：真实鼠标点击（探针用 CDP 合成点击）、跨真实午夜的自然跨天（用昨日日期写盘验证归一化）、打包安装版；未合并 `main`、未升版本号、未打包。

## 八、验收记录（2026-12-22，独立验收）

- 验收对象：分支 `reminder-kinds`，固定提交 `25a13da231225a49f1057ecdf7f0c3cac3c40d2b`（短哈希 `25a13da`），包含上一轮 `f827311`；开工时 HEAD、分支均正确，`git status --short` 无输出。
- 验收方式：独立会话只读审查实现，实际运行类型检查、构建、四个指定 E2E，并自写隔离探针覆盖状态、重启与真实 Electron 页面；未修改功能代码，未触碰用户真实运行数据。

### 验收条件逐项

1. **PASS**：`npm run typecheck` EXIT=0、`npm run build` EXIT=0（实际用 `npm --prefix "D:\Users\honor\Documents\Project\灵动岛" run ...` 执行）。
2. **PASS**：`node scripts/e2e-reminders.mjs` EXIT=0，A–M 全部 PASS。覆盖缺省 / 指定 `kind`、提醒型 `doneDay=今天` 与过期禁入队、昨日数据跨天清零并重计时、记录型 `count +1`，以及同名去重、上限、改间隔、关到开、喝水移除加回。
3. **PASS**：`node scripts/e2e-alert.mjs` EXIT=0，A–H 全部 PASS。提醒型主按钮写 `doneDay=今天`，「重新计时」不标完成，记录型主按钮 `count +1`；A–G 原路径无回归。
4. **PASS**：`node scripts/e2e-focus.mjs` EXIT=0（1–7），`node scripts/e2e-focus-lifecycle.mjs` EXIT=0（A–G）。
5. **PASS（隔离预览实测，物理鼠标除外）**：自写 `.tmp/independent-acceptance-probe.mjs` 最终整批 7/7 PASS、EXIT=0。设置页真实渲染默认选中「提醒型」；切「记录型」后输入「维生素」并添加，生成 `kind=record` 行，标签和「今天已记录 0 次」副标题正确；已有记录型行显示次数，喝水显示「记录型」；提醒型当天完成后副标题为「今天已完成，明天自动恢复」且按钮 `disabled=true`；添加前后 `documentElement.scrollWidth <= innerWidth`，无横向溢出。证据：`.tmp/independent-acceptance-probe-rerun-20261222.log`、`.tmp/independent-settings-kinds.png`。

### 补充路径核对

- **PASS**：设置页 `focusReminderReset` 后，提醒型 `doneDay=2026-12-22` 并清掉待确认提醒；保留该完成标记、仅把 `lastRemindedAt` 改成过期时间再重启，等待多个 tick 后仍 `alerts=[]`，且过期时间戳不被推进。
- **PASS**：提醒窗记录型主按钮实测 `count 2→3`、`doneDay=null` 并落盘；提醒型 / 记录型「重新计时」均不标完成、不计数。提醒型重计时后再次写入过期时间，仍会重新入队。
- **PASS**：写入 `day=doneDay=2026-12-21`、记录型 `count=7`、喝水 `cups=4` 且 `lastRemindedAt` 为昨日，重启后两条提醒 `day` 变为 `2026-12-22`，`doneDay=null`、`count=0`，喝水杯数归零，各 `lastRemindedAt` 重新设为当前时刻；旧到期提醒没有立即入队，跨天状态已写回文件。
- **PASS**：旧数据缺 `kind/count/doneDay` 时归一化为 `kind=remind/count=0/doneDay=null`，过期后正常入队；提醒窗点「已完成」后写入当天 `doneDay`。
- **PASS**：系统通知点击路径经代码核对为 `focusStore.ts:388` 的 `notify(..., () => resetReminder(id))`，与设置页「已完成」共用 `resetReminder`；记录型与提醒型均按同一类型分支处理。原生 Windows 通知的真实鼠标点击未执行，列入未验证范围。
- **PASS**：预设类型由 E2E 验证「起身活动 / 护眼休息」为 `remind`；喝水仍是独立 `water` 记录型。自写探针另验证改名、改间隔保持类型，同名添加被去重，第 4 条被拒绝，关→开清 `doneDay` 并重计时，移除 / 加回喝水保留 5 杯且不影响其它提醒。
- **PASS**：专注结束主按钮只清自己的提醒，不修改其它提醒的类型、次数、完成标记或计时，也不影响喝水杯数。

### 实际命令与输出摘要

- `node scripts/e2e-alert.mjs`：A–H PASS，EXIT=0。
- `node scripts/e2e-reminders.mjs`：A–M PASS，EXIT=0。
- `node scripts/e2e-focus.mjs`：1–7 PASS，EXIT=0。
- `node scripts/e2e-focus-lifecycle.mjs`：A–G PASS，EXIT=0；G 段实际生成「专注结束」系统通知。
- 上述命令实际均使用项目绝对路径执行，日志分别为 `.tmp/independent-e2e-*-20261222.log`，输出无 FAIL。
- 自写探针首轮因探针 B 段汇总变量作用域写错而报 `ReferenceError: before is not defined`；当时其余 6 段 PASS。只修正探针后整批重跑，最终 **7 PASS / 0 FAIL，EXIT=0**；未改产品代码。两份日志均保留。
- 探针结束后无残留项目 Electron 进程；真实 `%APPDATA%\lingdong-island\focus.json` 测试前后 SHA-256 均为 `E268A9FB5EF16B71937A14D8AD2B78840E79394414D2587A316A486504C70F8D`。

### 未验证范围

- 未做物理鼠标点击；设置页和提醒窗均通过真实 Electron 页面中的 CDP 合成点击验证。
- 未真实点击 Windows 系统通知；只运行了其共用的完成路径并审查通知回调绑定。
- 未等待真实午夜，使用昨日日期写盘并重启验证跨天归一化与重新计时。
- 未验证人耳铃声、打包安装版、多显示器与独占全屏场景。

**总结论：通过。阻断问题：无。**
