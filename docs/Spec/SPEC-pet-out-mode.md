# SPEC：桌宠出岛方式与设置页解耦

- 分支：`pet-out-mode`（从 `main` = `f658dfa` 拉出）
- 日期：2026-11-29
- 用户原话：「我在设置里面点自由行走，它就会立刻自由行走，应该是我在设置里面选择好出岛的方式，然后我在外面点了让他出岛，它就会以我在设置里面的那个方案来出岛。」
- 已确认的两个选择（`AskUserQuestion`）：
  1. 设置页点「自由走动 / 独立窗口」→ **只记住，不立刻出去**；
  2. 取消「只在岛里」这一档，改成**两档出岛方式**，在不在岛里完全由托盘「出岛 / 回到岛里」控制。

## 1. 目标

把「宠物现在在哪」和「出岛时用哪种方式」拆开：

- `petMode`（现状，保留）：`island` / `window` / `free`，表示**宠物此刻在哪**；
- 新增 `petOutMode`：`window` / `free`，表示**下次出岛用哪种方式**，只由设置页修改。

同时修掉用户报的 bug：托盘「让桌宠出岛…」写死 `petMode: 'window'`，回岛后再出岛会丢掉「自由走动」。

## 2. 修改范围

- `src/shared/types.ts`：新增 `PET_OUT_MODES` / `PetOutMode`（保留 `PET_MODES` / `PetMode` 作为运行态）。
- `src/main/prefsStore.ts`：`PrefsShape` 增加 `petOutMode`；`load()` 白名单解析；旧数据迁移（没有 `petOutMode` 时按当前 `petMode` 推导：`free` → `free`，`window`/`island`/缺失 → `window`）；`patchPrefs` 增加 `petOutMode`。
- `src/preload/index.ts`：`PrefsShape` 增加 `petOutMode`。
- `src/main/index.ts`：托盘「让桌宠出岛…」改为 `patchPrefs({ petMode: getPrefs().petOutMode ?? 'window' })`；「让桌宠回到岛里」不变。
- `src/renderer/src/settings/DeskPetSection.tsx`：设置页从三档「出现在哪里」改为两档「出岛方式」（独立小窗口 / 自由走动），只写 `petOutMode`；增加「当前状态」提示与说明文案。
- `scripts/e2e-deskpet-out.mjs`：按新语义改写 P3、P12、P13、P9g 等断言。
- 文档：`docs/facts/功能清单.md` 第 5 节桌宠模式说明、`docs/facts/数据规则.md` 的 `prefs.json` 字段表。

不改自由走动的算法、窗口位置记忆、皮肤切换、托盘菜单条数与文案格式。

## 3. 预期行为

1. 设置页只有「独立窗口 / 自由走动」两个出岛方式，选中只写 `petOutMode`，宠物**不会**立刻离开岛。
2. 托盘点「让桌宠出岛…」→ `petMode = petOutMode`：选独立窗口就开窗静止，选自由走动就开窗并随机漫步。
3. 托盘点「让桌宠回到岛里」→ `petMode = 'island'`，宠物窗口关闭、岛里岛仔回来，`petOutMode` 保留。
4. 回岛后再出岛，沿用 `petOutMode`（用户报的「自由走动变成独立窗口」不再出现）。
5. 宠物已在岛外时修改出岛方式：不立即切换，下次「回岛 → 出岛」时生效；设置页文案写明这一点。
6. 旧 `prefs.json`（只有 `petMode`、没有 `petOutMode`）升级：当前是 `free` 就用 `free`，其余用 `window`；不丢用户原来的选择。
7. 启动时若 `petMode` 是 `window` / `free`，仍按现状直接开宠物窗口（不改启动恢复语义）。

## 4. 必要依赖

无新增依赖、无新 IPC、无新窗口；复用 `patchPrefs` / `prefsSet` / `onPrefsWritten` / `petWindow.syncPetWindow()`。

## 5. 验收条件

| 编号 | 条件 | 判定方式 |
|---|---|---|
| V1 | 设置页点「独立小窗口」只写 `petOutMode=window`，宠物仍在岛里 | e2e：点按钮后 `prefs.petOutMode==='window'` 且 `petMode==='island'`、无 pet target、岛里岛仔 1 个 |
| V2 | 设置页点「自由走动」只写 `petOutMode=free`，宠物仍在岛里 | 同上，`petOutMode==='free'` |
| V3 | 出岛按 `petOutMode` | 走 `patchPrefs({petMode:'window'})` 等价路径：window → 开窗静止；free → 开窗并出现 `.walking` |
| V4 | 回岛保留 `petOutMode`，再出岛沿用 | 先 free 出岛 → 回岛 → 再出岛，`petMode==='free'` 且窗口恢复走动 |
| V5 | 旧数据迁移 | 预置 `{petMode:'free'}` 启动，`petOutMode` 读回 `free`；预置 `{petMode:'window'}` → `window` |
| V6 | 类型检查 / 构建 / 回归 | `npm run typecheck`、`npm run build` EXIT=0；`e2e-deskpet-out`、`e2e-deskpet`、`e2e-settings-shell` 通过 |

## 6. 自检记录（2026-11-29）

[实测] `npm run typecheck` EXIT=0；`npm run build` EXIT=0。

[实测] `node scripts/e2e-deskpet-out.mjs` → **PASS 108 过 / 0 败**：
- P3a 点「独立小窗口」后只落盘 `petOutMode=window`；
- P3b 选完没有立刻出岛（无 pet target、岛里岛仔 1 个）；
- P3c 出岛后 `petMode=petOutMode`；
- P12a–d 回岛后 `petMode=island`、窗口关闭、`petOutMode` 保留、岛仔回来；
- P13a/a2 点「自由走动」只落盘 `petOutMode=free`、不立刻出岛；P13b 出岛按 free 出来；
- P13h 收回岛里后窗口关闭；P9g-1/2/3 菜单与设置页的接线断言通过。

[实测] `node scripts/e2e-settings-shell.mjs` → **PASS 60/0**。

[实测] `node scripts/e2e-deskpet.mjs` → **34 过 / 1 败**：唯一失败 `D5a`（胶囊 21.18 vs 黄豆 21.52）在 `main` 基线（`.tmp/base` 重建后）同样失败，属既有取整/环境问题，与本次无关；新增的 D7a–e、D8a–d 全绿。

[未验证] 真人用托盘点「让桌宠出岛 / 回到岛里」——e2e 点不到系统原生菜单，测试走的是与菜单相同的 `patchPrefs` 落地路径；原生菜单标签与接线由 P9g 源码断言覆盖。安装版未重新打包。

## 7. 不做什么

- 不保留「只在岛里」按钮；回到岛里只走托盘 / 宠物右键 / 岛内右键的「让桌宠回到岛里」。
- 不在设置页加「立即出岛 / 立即回岛」按钮（用户只要求选择方式）。
- 不自定义托盘菜单文案（仍是「让桌宠出岛…」）。
- 不改自由走动的路线、停顿、速度算法。
- 不改宠物窗口位置记忆、皮肤、动作。
- 不改启动时「上次在外就继续在外」的语义。
