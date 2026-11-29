# SPEC-backdrop-live-stream：持续抓屏流，去掉底图延迟

> 事实依据：[`docs/facts/技术方案.md`](../facts/技术方案.md)（真透视底图链路）、
> [`docs/facts/本机约束与踩坑.md`](../facts/本机约束与踩坑.md)（抓屏 300ms）。
> 前序：[`SPEC-backdrop-refresh-fast.md`](SPEC-backdrop-refresh-fast.md)（快照轮询提速）。
> 本 SPEC 只写本次差异，不复制产品设定。

## 一、目标

用户第三轮反馈（2026-11-29）：「已展开先变黑色，过一会之后识别才变成对应的……延迟还是太高了，
我需要无延迟」。

快照轮询方案的地板是「单次 `desktopCapturer.getSources` 315ms + 成功后等待 0.4s」，
一拍约 0.72s，展开后还有一瞬间没有同形态的图、只能回退静态玻璃（在白字透明档看起来就是先黑）。
本 SPEC 改为**渲染层持有一条屏幕视频流**，逐帧合成岛背后的颜色，做到：
- 展开/收起瞬间底图就是当前形态、当前颜色，不再有黑色兜底帧；
- 背景变化在 1 帧左右跟上（30fps），肉眼无感；
- 快照轮询保留为流建立失败时的兜底。

## 二、修改范围

| 文件 | 改什么 |
|---|---|
| `src/main/index.ts` | 新增 `island:capture-source` IPC：返回岛所在屏的 `desktopCapturer` source id、显示器 bounds/scaleFactor、窗口 bounds。只在建流/换屏时调一次，不逐帧调 |
| `src/preload/index.ts` / `index.d.ts` | 暴露 `captureSource()` |
| `src/renderer/src/App.tsx` | 新增 live 流循环：`getUserMedia({ video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId } } })` → 隐藏 `<video>` → 每帧只把窗口左右各 1 列屏幕像素读进一个 2×N 小画布 → 逐行 smoothstep 插值填进 `.island-backdrop` 的 canvas。流不可用/被拒时回退现有快照轮询 |
| `src/renderer/src/styles.css` | `.island-backdrop` 支持 canvas（同定位、同滤镜）；快照兜底仍用背景图 |
| `docs/facts/技术方案.md`、`功能清单.md` | 同步新链路与延迟数字 |

现有快照链路、`SPEC-backdrop-no-freeze` 的超时兜底全部保留，不删。

## 三、预期行为

- 展开/收起、切换页面时底图连续跟随窗口尺寸，**不出现黑色/浅色静态兜底帧**（首帧流就绪前除外）。
- 岛背后窗口出现/消失/变色，岛内颜色约 **1 帧（≤100ms）** 跟上。
- 底图只采窗口左右两侧的桌面像素做横向插值，**岛自身永远不进底图**（避免自反馈变暗）。
- `mono` 主题彻底停止视频流并卸载 canvas；全屏避让隐藏时**不重建流**，用
  `track.applyConstraints({ frameRate: 5 })` 降到 5fps（保留最近一帧、省 CPU/GPU），
  恢复显示时提回 30fps——重建流要走主进程 `getSources` 约 300ms，恢复显示会先看到旧颜色。
- 流建立失败（系统拒绝/远程桌面）时退回快照轮询，功能不退化。
- 拖窗口/动画期间不再需要「抓屏闸门」——视频流不阻塞主进程。

## 四、必要依赖

无新增 npm 依赖。使用 Electron 内置的 `desktopCapturer` + `getUserMedia`（`chromeMediaSource: 'desktop'`）。

## 五、验收条件

1. 展开瞬间（≤100ms）OS 截图取样：岛内颜色 = 背景颜色，无黑色兜底帧。
2. 黑窗出现/移走在岛背后，≤150ms 岛内取样颜色跟随（OS 像素取样）。
3. 岛自身不出现在底图里（取样与截图核对）。
4. 静止桌面时 CPU 增量记录在案；确认**没有** Windows 捕获提示条/屏幕边缘黄色边框（OS 截图）。
5. 手动让流建立失败（如禁用策略）时自动回退快照链路，界面不空。
6. `npm run typecheck`、`npm run build` EXIT=0；`e2e-widget-drag` 通过。

## 六、不做什么

- 不改主题色、模糊参数、veil。
- 不引入原生 DXGI 模块或新的 npm 依赖。
- 不做多显示器热插拔的复杂处理（本机单屏；换屏时按当前窗口所在屏重建一次流）。
- 不删除快照轮询与超时兜底。

## 七、自检记录（2026-11-29）

**跑过的命令 [实测]**：`npm run typecheck` EXIT=0；`npm run build` EXIT=0；
`node scripts/e2e-widget-drag.mjs` **24/24 PASS**。

**流可行性 [实测]**（`.tmp/probe-live-stream.mjs`，`getUserMedia` + `chromeMediaSource: 'desktop'`）：
- 视频 **1920×1080 @ 29~30fps**，`track.getSettings()` 与屏一致；窗口 DIP 坐标
  （`window.screenX/outerWidth`）与主进程 `getBounds()` 完全一致（857,6,207,76）。
- 黑窗出现后，岛左边缘外 2px 的像素在窗口真正显示后约 **1~2 帧**变黑。
- OS 截图（`.tmp/live-stream-os.png`）**没有** Windows 捕获提示条/黄色边框。

**展开不再先黑 [实测]**（`.tmp/probe-live-white.mjs`，白窗在岛背后，页面内每 20ms 读
`canvas.island-backdrop` 中心像素）：
- 白窗稳定后收起态 `[255,255,255]`；
- 展开后 1s 内颜色序列为空（全程保持 255）——**没有黑/静态玻璃兜底帧**；
- 收起→再展开同样全程 255；`--island-lit` = 1（亮背景加深生效）。

**背景跟随 [实测]**（`.tmp/probe-live-verify.mjs`）：
- 1920×400 黑窗盖到岛背后，canvas 中心变 `[0,0,0]`；OS 取样展开态
  `islandMid=[23,23,23]`、`islandHead=[25,25,25]`、岛旁桌面 `[0,0,0]`；
  展开过程 canvas 颜色序列为空（保持黑，无闪）。
- 关掉黑窗后 **113ms** 内 canvas 回到壁纸色；OS 取样 `islandHead=[25,46,77]`。
- 岛自身不进底图：白窗测试中心像素就是 255，没有任何岛的暗色混入。

**兜底路径 [实测]**（`.tmp/probe-live-fallback.mjs`，重载前注入 `getUserMedia` 拒绝）：
- 6s 后 `.island-backdrop` 是 `DIV` + 背景图（快照路径），展开 1.5s 内换成正确展开图。
- 为此补了「展开踢一脚」：兜底路径原本收起态 2s 节拍，展开后要等满 2s 才抓下一拍。

**隐藏降帧 [实测]**（`.tmp/probe-applyconstraints.mjs`）：
- `applyConstraints({frameRate:1})` 后实测约 1.3fps，提回 30 后 29.5fps。
  实际用 **5fps**（最近一帧最多旧 200ms，代价约为 30fps 的 1/6）。

**CPU [实测，有噪声]**（`.tmp/probe-live-cpu.mjs`，按 electron.exe 进程树 5s 增量）：
- 应用基线（快照轮询）约 **128%** 单核（gpu 69 + 渲染 38 + 浏览器 21）；
- 只开流约 **150%**（+约 0.2 核）；流+逐帧合成与基线在噪声内（129%）。
  测的时候桌面上有直播画面在变，GPU 数字本身波动大，只作量级参考。

**没验证的范围**
- 全屏避让 hide→show 的真机路径：用自建全屏窗测试时避让判定没触发（`startup.log`
  里没有新的 avoid 记录），隐藏降帧/恢复只在 API 层验证了 `applyConstraints`。
- 多显示器 / 非 100% 缩放：本机单屏 100%（`scaleFactor=1`），换算按 scaleFactor 写了，没实测。
- 长时间常驻的功耗、直播/游戏下的抢占：只测了 5s 窗口的 CPU。
- 4s/5s 超时兜底路径仍无法伪造（见 `SPEC-backdrop-no-freeze`）。

## 八、补丁：切皮肤时瞬时切换，不保留上一款特征（2026-11-29）

**现象**：用户报「从任何一款皮肤切到透明皮肤，透明皮肤都会保留上一款皮肤的特征，
然后才变成透明」。

**原因 [实测]**：`.tmp/probe-theme-switch.mjs` 逐 25ms 采样发现两个独立问题。
1. 渲染层的流启动 effect 依赖 `islandTheme`，于是玻璃↔玻璃切换也会
   `stop()` 旧流、重新 `getUserMedia()`。旧轨停掉后 `<video>` 渲染黑帧，
   逐帧绘制把 canvas 画成 `[0,0,0]`，直到新流首帧到达——暗色玻璃→透明玻璃
   在 **1048ms** 内看到的是「黑色手机屏」，不是透明。
2. 非玻璃（`mono`）→透明时，旧代码在 `mono` 下卸载 canvas，切换后要等流
   重新起步，期间走静态玻璃兜底，**约 800ms** 保留深色玻璃观感。

**改法**
- 需要底图的判据从 `islandTheme === 'glass-clear'` 改为 `islandTheme !== 'mono'`
  （`needsBackdrop`），effect 依赖随之改为 `[needsBackdrop]`：玻璃↔玻璃切换
  不再重启流，canvas 保留上一帧继续画。
- canvas 常驻 DOM，用 `visibility` 控制显隐（首帧前 / `mono` 下 `hidden`），
  不再卸载；新增 `canvasReady` 状态，首帧画出来即置真。
- 兜底 DIV 与 veil 只在 `!canvasReady` / 非 `mono` 时出现；兜底 CSS 选择器
  由 `:has(.island-backdrop)` 改为 `.island:not(.has-backdrop)`，避免常驻的
  隐藏 canvas 让兜底样式被误判为「已有底图」。
- 轨道 `ended` 监听 + `snapshotStarted` 幂等守卫，流断了只回退一次快照。

**验收 [实测]**（`.tmp/probe-theme-switch.mjs`，切换后逐 25ms 记录）：
- `glass-dark → glass-clear`：**32ms** 内主题/样式切完，canvas 像素保持
  `[1,22,48]`，全程无 `[0,0,0]` 黑帧。
- `mono → glass-clear`：**21ms** 切完，保留最后一帧 `[4,25,56]`，无深色兜底。
- `glass-light → glass-clear`：26ms 切完，像素 `[3,22,49]` 起无缝续上。
- `glass-clear → glass-dark`：31ms 切完，滤镜从 `blur(26px) saturate(1.7)`
  变 `blur(22px) saturate(1.28)`，像素连续。

**回归 [实测]**：`npm run typecheck` / `npm run build` EXIT=0；
`e2e-widget-drag` **24/0**、`e2e-app-menu-collapse` **4/0**。
`.tmp/probe-live-fallback.mjs`（注入 `getUserMedia` 拒绝）：canvas `visibility:hidden`、
`div.island-backdrop` 带背景图、`has-backdrop` 存在，兜底路径未被常驻 canvas 破坏。
**未验证**：一次切换过程中恰好断流的叠加情况（`ended` 回退只做了单路径验证）。

## 九、补验：非 100% 缩放下采样列错位（2026-11-29，已修）

**来源**：独立验收前的边角补验。用 `--force-device-scale-factor=1.5` 强制 150% 缩放，
核对渲染层坐标单位与抓屏视频像素单位是否一致。

**结论 [实测]**：旧公式有一处真实错位。
- `window.screenX / outerWidth` 是 **DIP**，`displayBounds` 也是 **DIP**，而桌面捕获视频是
  **物理像素**。旧代码 `physW = displayBounds.width * scaleFactor` 后再 `kx = videoWidth / physW`，
  在视频恰为物理尺寸时 `kx = 1`，等于把 DIP 当物理用，采样列落到岛左侧很远。
- 150% 实测（窗口物理左边界 854，视频 1280×720，`displayBounds` 853×480 DIP）：
  旧代码算出 `leftX ≈ 567`（物理），偏左约 286px。
- **黑带对照**：屏幕左侧物理 500~700 放一条黑色竖带，岛左侧其余为白色。
  旧构建（安装版 0.6.9）canvas 中心 `[71,71,71]`（采到了黑带）；
  修复后同一场景 `[255,255,255]`（采样列回到岛右侧的白色区域）。同一 CDP 脚本对两个构建各跑一次。

**改法**：`kx = video.videoWidth / displayBounds.width`、`ky = video.videoHeight / displayBounds.height`，
不再把 `scaleFactor` 算进分母；100% 时数值与旧公式完全一致（`kx = 1`），非 100% 时正确换算。
只改渲染层绘制循环，快照兜底路径本来就按 `dip * sf * ratio` 换算，无此问题。

**回归**
- 新增 `scripts/verify-backdrop-scale.mjs`：直接从 `App.tsx` 抽取换算源码执行，
  覆盖 100% / 150%（视频物理像素与 DIP 尺寸两种）/ 副屏负坐标 / 四边钳制，**7/7 通过**。
- `npm run typecheck` EXIT=0；100% 下复跑白窗探针（展开全程无黑帧）、切皮肤探针
  （暗→透明 116ms、纯黑→透明 20ms、亮→透明 44ms，像素连续）。
- **未验证**：真多显示器（本机单屏），只在数学层覆盖负坐标；系统缩放由启动参数强制，
  没改真实显示设置后重登。

## 十、独立验收发现：左右采样列像素索引错位（2026-11-29，已修）

**来源**：独立验收（fresh context，对象提交 `6ae0ea4`）指出 `src/renderer/src/App.tsx`
中读取左右采样列时用错了步长。

**根因 [实测]**：中间画布 `cols` 是 **2 宽 × 128 高**（左列 x=0、右列 x=1），
每行 8 字节，正确下标是左列 `y*8`、右列 `y*8+4`；旧代码写成 `y*4` 与 `(y+H)*4`
（那是 1 宽 × 256 高的步长）。结果每一行的左右采样值都取到了错的列/行：
- `y=1` 的左列读到右列第 0 行；
- `(y+H)*4` 实际读到第 64 行往下的列。
纯色背景（左右上下同色）下完全看不出来，所以此前的白窗/黑窗探针都通过了；
真实壁纸有纵向渐变时颜色会错。

**改法**：`li = y * 8`、`ri = y * 8 + 4`，并补注释说明 2 宽画布的行距。

**验证 [实测]**
- 新增 `scripts/verify-backdrop-pixels.mjs`：从 `App.tsx` 抽取采样读取 + 插值循环，
  用合成的 2×128 像素跑。修复前 **4 项失败**（`y=1` 最左取到右列色 `[200,210,220]`），
  修复后 **全部通过**；同时覆盖「左右同色但逐行变化」场景，防止行错位。
- 实拍纵向黑带（屏幕 y=200~400 全宽黑，其余白，岛展开）：
  - 修复后 canvas 行 5/20/50/70 = `[255,255,255]`，行 95/110/120 = `[0,0,0]`；
  - 安装版 0.6.9（旧代码）同一场景行 20/50/70/95/110/120 全是 `[126~143]` 灰，
    与「上下两段颜色混在一起」的预期完全一致。
  探针 `.tmp/probe-pixel-bands.mjs`（临时），截图 `.tmp/bands-live.png`。
- `scripts/verify-backdrop-scale.mjs` 仍 7/7；`npm run typecheck` EXIT=0。
- **未验证**：真实壁纸下的观感（需要人眼看），其它主题共用同一画布逻辑。

## 十一、独立验收记录（2026-11-29）

**验收方**：未参与实现的独立会话（fresh context）。完整记录：`.tmp/acceptance-report.md`。

**首轮（对象 `6ae0ea4`）**：7 份 SPEC 中 6 份通过或仅剩人工项；判「不通过」的是本 SPEC
的像素索引缺陷（第十节）。同轮确认：`pet-out-mode` V1–V5、`glass-clear-ink-option` 功能项、
`island-stay-expanded` 1–5/7、`backdrop` 兜底路径均通过；`e2e-deskpet` 有两个既有时序/基线
失败（D3a/D3b 首帧未就绪、D5a 几何差，与本次改动无关）。

**复核（对象 `f1179fd`）**：**确认修复**。
- 改法核对：`li=y*8`、`ri=y*8+4` 与 2 宽×128 高（行距 8 字节）一致，`y=127` 不越界。
- 新脚本有判别力：`scripts/verify-backdrop-pixels.mjs` 在 `f1179fd` 上 5/5；把
  `git show 6ae0ea4:src/renderer/src/App.tsx` 抽到临时目录跑同一脚本，**4 项失败**。
- 独立复现真实数据：展开岛 + 全宽分屏窗（y 0–180 白 / 180–700 黑），App canvas
  y=8/32/64 为 `[255,255,255]`、y=96/120 为 `[0,0,0]`；修复索引复刻逐点一致，
  旧索引复刻 y=32/64/96/120 全为 `[126,126,126]`。
- 回归：typecheck/build EXIT=0、scale 7/7、`e2e-widget-drag` 24/24、
  `e2e-app-menu-collapse` 4/0。
- 本轮窄范围未发现新问题。

**仍未覆盖**：真实壁纸肉眼观感、多显示器/其它缩放、避让与全屏回归、no-freeze 的挂死
超时（无法伪造）、原生托盘点击、拖文件进岛不收起、持续流 CPU 与捕获提示条。
