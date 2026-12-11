# SPEC-autostart-persist：开机自启状态持久化与更新后自动恢复

- 日期：2026-12-11
- 分支：`fix-autostart-persist`（基线 `main` = 0.6.12）
- 状态：已实现、已合并发版 0.6.13（2026-12-11）；独立验收按批次统一做

## 一、目标

用户 2026-12-11 反馈：「每次安装之后都要记住他之前是不是打开的状态，你每次更新完他都不是我之前的状态」。

开机自启状态目前**只**存在 Windows 注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的一条值里（值名 = appId `com.xcjack.lingdong-island`，内容为 `"<安装路径>\灵动岛.exe" --hidden`），应用数据里没有任何记录。注册表项一旦被删除、改名或指向旧路径，状态就永久丢失：

- 卸载会删掉这条 Run 值，重装不会恢复（2026-11-18 已有实测记录）。
- 早期版本用 `electron.app.灵动岛` 作值名，改用自定义 appId 后读不到旧值（2026-11-17 记录过因此出现两个岛）。
- 安装目录变化后旧值指向旧 exe，新安装读回 false。

本次把用户选择持久化到 `prefs.json`（位于 `%APPDATA%\lingdong-island`，更新与卸载都不会删），启动时与系统状态对账，缺失就补回。

## 二、修改范围

- `src/main/prefsStore.ts`：`PrefsShape` 新增 `autoStart?: boolean`，`load()` 原样带出合法布尔值。
- `src/main/index.ts`：`autostart:set` 同步写偏好；新增启动对账 `reconcileAutostart()`，在 `setupPrefsStore()` 之后、`createWindow()` 之前调用；结果写入 `startup.log`。
- `docs/状态.md`、`docs/facts/功能清单.md`：记录行为。

不改设置页 UI，不改 IPC 通道名，不改 `docs/facts/` 里其它历史记录。

## 三、预期行为

1. 设置页打开自启 → 写入系统 Run 值，同时把 `autoStart: true` 写进 `prefs.json`；关闭同理写 `false`。
2. 每次**安装版**启动时对账（开发版不执行，避免把自启写到 `electron.exe` 上）：
   - 偏好为 `true`、系统项不存在 → 重新写入系统项（恢复开机自启）。
   - 偏好为 `false`、系统项存在 → 删掉系统项（保持用户最后的选择）。
   - 偏好缺失（本功能引入前的老数据）、系统项存在 → 按「开」补写偏好，不改系统。
   - 其它情况不动。
3. 对账失败不弹窗、不阻止启动，只写 `startup.log`。
4. 卸载后重装同一路径：偏好保留 → 下次启动自动恢复自启（如果卸载前是开）。
5. 用户在 Windows「启动应用」里手动禁用的情形不在本次处理范围（Run 值仍在，系统层面禁用；这与修改前行为一致）。

## 四、必要依赖

- 无新增依赖。持久化复用现有 `prefsStore` 的 `load/save/patchPrefs`。
- 系统读写仍用 Electron `app.getLoginItemSettings` / `app.setLoginItemSettings`，不改注册表写法。

## 五、验收条件

- A1 `autostart:set(true/false)` 后 `prefs.json` 的 `autoStart` 与系统状态一致。
- A2 安装版：偏好 true + 手工删掉 Run 值 → 重启应用后 Run 值被补回、`autostart:get` 返回 true。
- A3 安装版：偏好 false + 手工写回 Run 值 → 重启应用后 Run 值被删掉、`autostart:get` 返回 false。
- A4 偏好缺失 + 系统项存在 → 启动后 `prefs.json` 记为 true，系统项不动。
- A5 开发版 / e2e 启动不触发对账（不产生或修改自启项）。
- A6 `npm run typecheck`、`npm run build` 通过；`e2e-settings-shell` 回归 PASS。

## 六、不做什么

- 不读取或修改 Windows `StartupApproved`（任务管理器里的禁用开关）。
- 不迁移 `electron.app.灵动岛` 这类历史值名；单实例锁已兜底双开。
- 不在开发版写真实自启项。
- 不改设置页外观与文案。
- 不做「卸载时清理偏好」这类反向操作。

## 七、实现要点

1. `autostart:set`：先 `patchPrefs({ autoStart })` 记录用户意图，再调 `setLoginItemSettings`，最后用真实值广播并返回。
2. `reconcileAutostart()`：`app.isPackaged && process.platform === 'win32'` 才执行；按 `pref` 与 `getLoginItemSettings({ args: AUTOSTART_ARGS }).openAtLogin` 四种组合处理，结果 `startupLog('autostart: ...')`。
3. 恢复后再次读取真实值，避免「写了但系统拒绝」时日志与实际不符。
4. 偏好缺失且系统为开时，用 `patchPrefs({ autoStart: true })` 落盘一次。

## 八、自检记录

实现方自检（2026-12-11）：

- `npm run typecheck`：EXIT=0（node + web）。
- `npm run build`：EXIT=0。
- 打包版探针（`.tmp/probe-autostart-set.mjs`，隔离 userData + CDP，跑完恢复原注册表值）：
  - [已核验] `autostartSet(true)` → 返回 true、`prefs.json` 写入 `autoStart: true`、Run 值存在、`autostartGet()` 返回 true。
  - [已核验] `autostartSet(false)` → 返回 false、`autoStart: false`、Run 值被删除、`autostartGet()` 返回 false。
- 打包版启动对账探针（`.tmp/probe-autostart-reconcile.mjs`，`.tmp/autostart-test/win-unpacked` 构建产物 + 隔离 userData）：
  - [已核验] A2 偏好 true、删掉 Run 值 → 启动日志 `autostart: restore pref=true os=false -> true`，Run 值被补回。
  - [已核验] A3 偏好 false、手工写入 Run 值 → 日志 `autostart: clear pref=false os=true -> false`，Run 值被删除。
  - [已核验] A4 偏好缺失、Run 值存在 → 日志 `autostart: adopt os=true into prefs`，`prefs.json` 写入 `autoStart: true`，Run 值未改。
- 开发版不执行对账（`app.isPackaged` 门控），e2e 未触发对账。
- `node scripts/e2e-settings-shell.mjs`：PASS 60 / 0（S9a–S9e 自启读写与双向同步全绿）。

**实现期发现并修掉的问题（测试卫生）**：`e2e-settings-shell` 的 S9 会真实写/删 HKCU Run 里的自启项，原恢复逻辑用 dev 版 `autostartGet()` 记原值再 `autostartSet()` 写回；dev 版 exe 路径与安装版不同，安装版那条 Run 值在 dev 版读出来是 false，写回实际是 `autostartSet(false)`，会把用户真实的开机自启项删掉。已改为测试开始前直接从注册表快照原始字符串、finally 用 `reg.exe` 原样写回。验证：手工写入一条模拟原值（`"C:\Windows\notepad.exe" --hidden`）→ 跑全量 e2e PASS 60/0 → 结束后原值逐字符一致；模拟值随后删除。

**实现期发现并修掉的问题**：第一版只改了 `load()`，没有把 `autoStart` 接进 `applyPatch()` 的字段白名单，`autostartSet` 走 `patchPrefs` 时会被静默丢弃（A4 探针发现 `prefs.json` 里没有 `autoStart`）；已补上白名单与删除分支后重跑通过。

**未验证**：真实重启电脑后由 Windows 拉起（沿用历史未验证项）；卸载→重装整条链路（本次用「删 Run 值 + 重启」模拟等价场景，未真的卸载）；Windows「启动应用」里手动禁用后的表现（不在本次范围）。

## 九、验收记录

- 2026-12-11 用户经 AskUserQuestion 选择「合并、打包装机并推送（推荐）」，明确授权合并、打包安装与发版。已合并 `main`（合并提交 `403c846`），版本 `0.6.13`（版本提交 `22ccbd5`），打包装机并发布。
- **独立验收 [已核验]（2026-12-11，fresh context，未参与实现）**：对象固定提交 `373b24b`（含本 SPEC 代码提交 `63c3780` / `45ff9c6`、版本提交 `22ccbd5`；`22ccbd5→373b24b` 仅 3 个文档文件）。结论 **通过**，A1–A6 全部通过：
  - A1 探针 set(true)/set(false)：`prefs.autoStart`、Run 项、`autostartGet()` 三方一致；`prefsStore` 的 `load()` 与 `applyPatch()` 均已接入。
  - A2 `restore pref=true os=false -> true` 且 Run 补回；A3 `clear pref=false os=true -> false` 且 Run 删除；A4 `adopt os=true into prefs` 且 Run 不动。
  - A5 开发版/e2e 的 `startup.log` 中 `autostart:` 行数为 0，打包版有对账行，形成对照。
  - A6 `typecheck` / `build` EXIT=0；`e2e-settings-shell` PASS 60/0。
  - 用户真实自启（验收时为开）在 e2e 与探针前后保持 `"D:\软件\灵动岛\灵动岛.exe" --hidden` / `autoStart=true` 不变。
  - 验收方报告：`.tmp/独立验收-0.6.12-0.6.13.md`。
- 残余风险（验收方提出，[推断]）：`autostart:set` 先写 prefs 再写系统，若系统拒绝写入，prefs 会保留用户意图而系统仍为旧值。本实现方判断不按缺陷修改：返回值与广播用真实系统值，下次安装版启动对账会再次尝试恢复；若真实现场出现拒绝，再另开 SPEC 决定是否回写偏好。
- 已知未验证：真实重启电脑由 Windows 拉起、真实卸载→重装整链路（以删 Run 值 + 重启模拟）、Windows「启动应用」手动禁用后的表现（不在本次范围）。
