# SPEC-pick-download-browser：更新「直接下载」可选浏览器

- 日期：2026-12-11
- 分支：`pick-download-browser-v2`（基线 `main` = 0.6.11；原 `pick-download-browser` 基于 0.6.6，已按远端新代码重放）
- 状态：已实现，待独立验收（2026-12-11 打包装机 + 发版 0.6.12）

## 一、目标

用户的朋友反馈：设置 → 常规 → 更新 →「直接下载」会交给系统默认浏览器打开安装包直链；他的默认浏览器是 Chrome，Chrome 下载这个 GitHub 直链特别慢，换其它浏览器就正常。

本次让「直接下载」可以选择用哪个浏览器打开直链，不再强制走系统默认浏览器。用户 2026-12-11 先选「每次点击都弹列表」，随后反馈「每点都询问一次不方便」，改为**拆分按钮**：左半主键仍直接用系统默认浏览器，右半小箭头才弹列表选其它浏览器。

## 二、修改范围

- `src/main/updater.ts`：新增浏览器枚举、命令解析与指定浏览器启动；`update:open-download` 支持可选浏览器 id。
- `src/main/runPs.ts`：不修改，复用现有 `runPowerShell`（已带 UTF-8 输出前缀、异步、带超时）。
- `src/shared/types.ts`：新增 `BrowserChoice` 类型。
- `src/preload/index.ts`：新增 `updateBrowsers()`，扩展 `updateOpenDownload(browserId?)`。
- `src/renderer/src/settings/SettingsApp.tsx`：「直接下载」按钮改为打开浏览器选择菜单。
- `src/renderer/src/settings/settings.css`：菜单样式。
- `scripts/e2e-update-browser.mjs`：新增自动化测试。
- `docs/状态.md`、必要时 `docs/facts/功能清单.md`：记录本次交付。

## 三、预期行为

1. 「直接下载」是**拆分按钮**（用户 2026-12-11 反馈后改）：左半主键点一下就直接用系统默认浏览器下载，不再每次询问；右半小箭头才弹出浏览器列表，用于默认浏览器慢时临时换一个。
2. 菜单只列系统注册的浏览器（Chrome / Edge / 夸克 / 豆包 / Firefox 等），**显示名原样使用注册表里的名字，支持中文**；默认浏览器带「默认」标记。菜单不再重复放「系统默认浏览器」，那一项就是左半主键。
3. 选某个浏览器 → 用该浏览器注册的 `shell\open\command` 模板启动它，并把直链填进去（模板含 `%1`/`%L` 时替换，不含时追加到参数末尾）。左半主键 → `shell.openExternal(直链)`。
4. 菜单打开时：点击菜单外关闭；按 Esc 关闭；再次点右箭头也关闭。菜单位置不遮挡按钮，超出可用高度时菜单内滚动。
5. 浏览器列表第一次打开时异步枚举（实测约 0.4 秒），期间显示「正在查找浏览器…」；枚举失败或没有已装浏览器时菜单只显示一句提示，左半主键照常可用，不弹错误。
6. 不改动系统默认浏览器设置，不写任何注册表；不记忆上次选择。

## 四、必要依赖

- 无新增 npm 依赖。
- 枚举方式：PowerShell 5.1 读取 `HKLM/HKCU\SOFTWARE\Clients\StartMenuInternet` 与 `HKCU\...\UrlAssociations\http\UserChoice`，输出一行 JSON。
- 启动方式：`node:child_process.spawn`（`detached` + `stdio:'ignore'`），不使用 `spawnSync`（主进程禁令）。
- 本机实测 [已核验]：枚举输出含 `Google Chrome` / `Microsoft Edge` / `夸克 Quark` / `豆包` / `Tabbit浏览器` 等，中文名正常；单次约 375 ms。Chrome / Edge 可执行文件带 `--version` 启动成功；夸克注册命令为 `D:\软件\夸克\Quark\quark.exe --brand-quark`。
- IE 注册项在 Windows 11 上仍存在，但已无法作为独立浏览器使用（打开会被重定向到 Edge），枚举时按可执行文件名 `iexplore.exe` 过滤，避免误导。

## 五、验收条件

- A1 「直接下载」呈拆分按钮：左半主键、右半带下箭头的选择键；右箭头能弹出浏览器列表，至少一个已安装浏览器，中文名不乱码。
- A2 点左半主键不弹菜单，直接走系统默认浏览器路径。
- A3 选择具体浏览器后，主进程解析出的可执行文件与参数正确（e2e 用假启动钩子记录 exe 并断言；真实 spawn 由本机探针单独验证）。
- A4 Esc、点击菜单外、再次点右箭头三种方式都能关闭菜单。
- A5 枚举失败 / 无已安装浏览器时菜单显示提示，左半主键仍可用。
- A6 `npm run typecheck`、`npm run build` 通过；新增 e2e PASS；`e2e-settings-shell` 回归 PASS。
- A7 不修改注册表、不改变系统默认浏览器（由实现方式保证，e2e 不做破坏性操作）。

## 六、不做什么

- 不在设置里保存「固定使用的浏览器」偏好。
- 不接管「打开发布页」「检查更新」「应用内下载」等其它更新入口。
- 不读取/修改 `UserChoice` 之外的系统默认设置，不写注册表。
- 不显示浏览器图标（先做文字列表，避免为取图标引入额外成本）。
- 不处理非 Windows 平台。
- 不做「自动测速并推荐最快浏览器」。

## 七、实现要点

1. 主进程维护一次枚举缓存（5 分钟），`update:list-browsers` 返回 `{ id, name, isDefault }[]`，`id` 为可执行文件路径；渲染层拿到的 id 在主进程再次校验存在后才启动。
2. 命令解析：按引号切分命令模板；对未加引号且含空格的路径，从短到长拼接前缀并用 `existsSync` 找到真实 exe（如 IE 的 `C:\Program Files\Internet Explorer\iexplore.exe`）。
3. 默认浏览器判定：`UserChoice` 的 `ProgId` 与该浏览器 `Capabilities\URLAssociations\http` 相等（忽略大小写）。
4. 同一可执行文件只保留一条（HKLM 优先于 HKCU）。
5. e2e 专用钩子（只在测试脚本设置）：
   - `ISLAND_FAKE_UPDATE`：一段 JSON，直接把更新状态置为指定值，让「直接下载」按钮在开发版里可见。
   - `ISLAND_FAKE_BROWSER_LAUNCH`：只记录将启动的 exe 与参数到 `startup.log`，不真正拉起浏览器，避免测试弹窗/下载。

## 八、自检记录

实现方自检（2026-12-11）：

- `npm run typecheck`：EXIT=0（node + web 两段）。
- `npm run build`：EXIT=0。
- `node scripts/e2e-update-browser.mjs`：**PASS 21 / FAIL 0**（2026-12-11 在 0.6.11 基线上重跑同结果）。覆盖：拆分按钮出现、右箭头弹菜单、枚举结果与 IPC 一致且中文名无乱码、Esc 关闭、点外关闭、选择具体浏览器后主进程解析出的 exe 与 `v9.9.9` 直链正确（假启动）、左半主键不弹菜单且走系统默认分支（假启动）。
- `node scripts/e2e-settings-shell.mjs`：PASS 60 / FAIL 0（设置窗口回归）。首跑与 `e2e-update-browser` 串在同一条命令里执行时报「1 过 / 1 败」并提前中断（疑为上一测试残留进程/隔离目录未释放），单独重跑 60/0；两次运行之间未改任何代码。
- `node scripts/perf-click-latency.mjs`：全通过（`src/main` 内 `spawnSync` 为 0；启动 896 ms；点击 IPC P95=10 ms）。
- 本机探针（`.tmp/probe-browsers.ps1` / `.tmp/probe-browser-parse.mjs`，不进交付提交）：
  - [已核验] 注册表枚举返回 6 条（Chrome / IE / Edge / 夸克 / 豆包 / Tabbit浏览器），中文显示名与含中文的安装路径正常；单次约 375 ms。
  - [已核验] 命令解析能从 `"C:\Program Files\...\chrome.exe"`、未加引号的 `C:\Program Files\Internet Explorer\iexplore.exe`、`D:\软件\夸克\Quark\quark.exe --brand-quark` 中取出正确 exe 与固定参数。
  - [已核验] Chrome 158.0.8127.37、Edge 158.0.4370.61 带 `--version` 启动并返回版本；夸克启动 EXIT=0。

**未验证**：

- 真实使用路径「点菜单里的某个浏览器 → 浏览器打开 GitHub 直链并开始下载」未做（会真的产生 124 MB 下载 / 弹浏览器），自动化用 `ISLAND_FAKE_BROWSER_LAUNCH` 只验证到启动命令为止。模板替换与 spawn 机制分别由探针验证。
- 装机版（`D:\软件\灵动岛\`）未打包复验，本次为开发版数据隔离环境。
- 枚举失败分支只做了代码路径检查，未人为制造 PowerShell 失败现场。

## 九、验收记录

- **独立验收 [已核验]（2026-12-11，fresh context，未参与实现）**：对象固定提交 `373b24b`（功能提交 `5898582`、版本提交 `7f07e88`、合并提交 `d40b522`；`22ccbd5→373b24b` 仅文档改动）。结论 **通过**，验收条件 A1–A7 全部通过：
  - A1 拆分按钮与右箭头菜单：e2e U1–U3 全绿；IPC 枚举实测 5 条（Chrome / Edge / Quark / 豆包 / Tabbit浏览器），中文显示名正常。
  - A2 左半主键不弹菜单、走系统默认浏览器：代码与 e2e U7 一致，日志为 `update: fake launch default …`。
  - A3 选中浏览器后 exe 与参数正确：Chrome 假启动命令正确；`probe-browser-parse.mjs` 对 6 条注册命令解析均正确（含中文路径、夸克 `--brand-quark`）。
  - A4 Esc / 点外 / 再次点右箭头均关闭：e2e U4、U5 通过；新增一次性探针实测二次点击后菜单关闭、`aria-expanded=false`。
  - A5 枚举失败 / 无浏览器提示：代码核对通过，未人为制造 PowerShell 失败现场。
  - A6 `typecheck` / `build` EXIT=0；`e2e-update-browser` PASS 21/0；`e2e-settings-shell` PASS 60/0。
  - A7 不改注册表、不改默认浏览器：`src/main/updater.ts` 无注册表写操作，枚举 PowerShell 只读。
  - 验收方报告：`.tmp/独立验收-0.6.12-0.6.13.md`。
- 未验证（沿用）：真实点菜单浏览器打开 GitHub 直链并开始下载（会触发 124 MB 下载）；枚举失败现场；`%1`/`%L` 占位符替换分支（本机浏览器命令均无占位符，只做了代码核对）。
