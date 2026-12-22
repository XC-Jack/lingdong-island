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
